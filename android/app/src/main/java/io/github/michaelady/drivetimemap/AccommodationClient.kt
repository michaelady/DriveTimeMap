package io.github.michaelady.drivetimemap

import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

data class StayLinks(
    val website: String,
    val googleMaps: String,
    val googleHotels: String,
    val booking: String,
    val airbnb: String,
)

data class StayTrip(
    val checkin: String,
    val checkout: String,
    val adults: Int = 2,
    val children: Int = 0,
    val rooms: Int = 1,
    val childAges: List<Int> = emptyList(),
)

data class Stay(
    val id: String,
    val name: String,
    val tourism: String,
    val typeLabel: String,
    val lat: Double,
    val lng: Double,
    val address: String,
    val area: String,
    val stars: String,
    val website: String,
    val fromStart: String,
    val links: StayLinks,
    val phone: String = "",
    val description: String = "",
    val facilities: List<String> = emptyList(),
    val image: String = "",
    val wikimediaCommons: String = "",
    val wikidata: String = "",
    val photoUrl: String = "",
    val photoSource: String = "",
    val distanceKm: Double = 0.0,
    val edgeKm: Double = 0.0,
    val toEdge: String = "",
    val periphery: Boolean = false,
    val googleRating: Double = Double.NaN,
    val googleReviewCount: Int = 0,
)

data class StaySearchResult(
    val stays: List<Stay>,
    val totalInside: Int,
    val bookingArea: String,
    val airbnbArea: String,
    val googleHotelsArea: String,
)

object AccommodationParser {
    const val MAX_DISPLAYED_STAYS = 120
    const val PERIPHERY_FRACTION = 0.25

    val facilityLabels = mapOf(
        "wifi" to "Wi-Fi",
        "parking" to "Parking",
        "pets" to "Pets allowed",
        "pool" to "Pool",
        "restaurant" to "Breakfast / restaurant",
        "ac" to "Air conditioning",
        "wheelchair" to "Wheelchair accessible",
    )

    private val typeTourism = mapOf(
        "hotel" to listOf("hotel", "motel"),
        "guesthouse" to listOf("guest_house"),
        "apartment" to listOf("apartment"),
        "hostel" to listOf("hostel"),
        "chalet" to listOf("chalet", "camp_site", "alpine_hut", "caravan_site"),
    )

    fun typeLabel(tourism: String): String {
        return when (tourism) {
            "hotel" -> "Hotel"
            "motel" -> "Motel"
            "guest_house" -> "Guesthouse"
            "apartment" -> "Apartment"
            "hostel" -> "Hostel"
            "chalet" -> "Chalet"
            "camp_site" -> "Campsite"
            "alpine_hut" -> "Alpine hut"
            "caravan_site" -> "Caravan site"
            else -> "Accommodation"
        }
    }

    fun tourismValues(typeIds: List<String>): List<String> {
        val selected = typeIds.ifEmpty { typeTourism.keys.toList() }
        return selected.flatMap { typeTourism[it].orEmpty() }
    }

    fun pointInRing(lat: Double, lng: Double, ring: List<LatLngPoint>): Boolean {
        if (ring.size < 3) {
            return false
        }
        var inside = false
        var j = ring.size - 1
        for (i in ring.indices) {
            val yi = ring[i].lat
            val xi = ring[i].lng
            val yj = ring[j].lat
            val xj = ring[j].lng
            val crosses = (yi > lat) != (yj > lat) && lng < (xj - xi) * (lat - yi) / (yj - yi) + xi
            if (crosses) {
                inside = !inside
            }
            j = i
        }
        return inside
    }

    fun pointInPolygons(lat: Double, lng: Double, polygons: List<PerimeterPolygon>): Boolean {
        for (polygon in polygons) {
            if (!pointInRing(lat, lng, polygon.outer)) {
                continue
            }
            if (polygon.holes.none { pointInRing(lat, lng, it) }) {
                return true
            }
        }
        return false
    }

    data class Bounds(val south: Double, val west: Double, val north: Double, val east: Double)

    fun boundsOf(polygons: List<PerimeterPolygon>): Bounds? {
        var south = Double.POSITIVE_INFINITY
        var west = Double.POSITIVE_INFINITY
        var north = Double.NEGATIVE_INFINITY
        var east = Double.NEGATIVE_INFINITY
        for (polygon in polygons) {
            for (point in polygon.outer) {
                south = minOf(south, point.lat)
                north = maxOf(north, point.lat)
                west = minOf(west, point.lng)
                east = maxOf(east, point.lng)
            }
        }
        if (!south.isFinite() || !west.isFinite()) {
            return null
        }
        val pad = 0.002
        return Bounds(
            south = maxOf(-90.0, south - pad),
            west = maxOf(-180.0, west - pad),
            north = minOf(90.0, north + pad),
            east = minOf(180.0, east + pad),
        )
    }

    fun escapeRegex(value: String): String {
        return value.replace(Regex("""[\\^$.*+?()\[\]{}|]"""), """\\$0""")
    }

    fun buildQuery(bounds: Bounds, typeIds: List<String>, keyword: String): String {
        val tourism = tourismValues(typeIds)
        if (tourism.isEmpty()) {
            throw IsochroneException("Choose at least one accommodation type.")
        }
        val bbox = "${bounds.south},${bounds.west},${bounds.north},${bounds.east}"
        val tourismFilter = """["tourism"~"^(${tourism.joinToString("|")})$"]"""
        val nameFilter = if (keyword.isBlank()) "" else """["name"~"${escapeRegex(keyword.trim())}",i]"""
        return """
            [out:json][timeout:40];
            (
              nwr$tourismFilter$nameFilter($bbox);
            );
            out center tags;
        """.trimIndent()
    }

    fun staysFromOverpass(payload: JSONObject): List<Stay> {
        val elements = payload.optJSONArray("elements") ?: return emptyList()
        val stays = mutableListOf<Stay>()
        val seen = mutableSetOf<String>()
        for (index in 0 until elements.length()) {
            val element = elements.optJSONObject(index) ?: continue
            val tags = element.optJSONObject("tags") ?: JSONObject()
            val center = element.optJSONObject("center")
            val lat = if (element.has("lat")) element.optDouble("lat") else center?.optDouble("lat") ?: Double.NaN
            val lng = if (element.has("lon")) element.optDouble("lon") else center?.optDouble("lon") ?: Double.NaN
            if (lat !in -90.0..90.0 || lng !in -180.0..180.0) {
                continue
            }
            val id = "${element.optString("type", "node")}/${element.optLong("id")}"
            if (!seen.add(id)) {
                continue
            }
            val tourism = tags.optString("tourism")
            val name = tags.optString("name").trim().ifBlank { "Unnamed ${typeLabel(tourism).lowercase()}" }
            val street = listOf(tags.optString("addr:housenumber"), tags.optString("addr:street"))
                .filter { it.isNotBlank() }
                .joinToString(" ")
            val area = tags.optString("addr:city").ifBlank { tags.optString("addr:place") }.ifBlank { tags.optString("is_in:city") }
            val address = listOf(street, area).filter { it.isNotBlank() }.joinToString(", ")
            val websiteRaw = tags.optString("website").ifBlank { tags.optString("contact:website") }.trim()
            val website = when {
                websiteRaw.isBlank() -> ""
                websiteRaw.startsWith("http://") || websiteRaw.startsWith("https://") -> websiteRaw
                else -> "https://$websiteRaw"
            }
            stays.add(
                Stay(
                    id = id,
                    name = name,
                    tourism = tourism,
                    typeLabel = typeLabel(tourism),
                    lat = lat,
                    lng = lng,
                    address = address,
                    area = area,
                    stars = tags.optString("stars").trim(),
                    website = website,
                    fromStart = "",
                    links = StayLinks("", "", "", "", ""),
                    phone = tags.optString("phone").ifBlank { tags.optString("contact:phone") }.trim(),
                    description = tags.optString("description").ifBlank { tags.optString("description:en") }.trim(),
                    facilities = facilitiesFromTags(tags),
                    image = tags.optString("image").trim(),
                    wikimediaCommons = tags.optString("wikimedia_commons").trim(),
                    wikidata = tags.optString("wikidata").trim(),
                ),
            )
        }
        return stays
    }

    fun haversineKm(lat1: Double, lng1: Double, lat2: Double, lng2: Double): Double {
        val dLat = Math.toRadians(lat2 - lat1)
        val dLng = Math.toRadians(lng2 - lng1)
        val a = sin(dLat / 2) * sin(dLat / 2) +
            cos(Math.toRadians(lat1)) * cos(Math.toRadians(lat2)) * sin(dLng / 2) * sin(dLng / 2)
        return 6371.0 * 2 * asin(sqrt(a))
    }

    fun compassDirection(fromLat: Double, fromLng: Double, toLat: Double, toLng: Double): String {
        val y = sin(Math.toRadians(toLng - fromLng)) * cos(Math.toRadians(toLat))
        val x = cos(Math.toRadians(fromLat)) * sin(Math.toRadians(toLat)) -
            sin(Math.toRadians(fromLat)) * cos(Math.toRadians(toLat)) * cos(Math.toRadians(toLng - fromLng))
        val bearing = (Math.toDegrees(atan2(y, x)) + 360.0) % 360.0
        val labels = listOf("north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest")
        return labels[(kotlin.math.round(bearing / 45.0).toInt()) % 8]
    }

    fun describeFromStart(stayLat: Double, stayLng: Double, startLat: Double, startLng: Double): String {
        val km = haversineKm(startLat, startLng, stayLat, stayLng)
        val distance = if (km < 1) "${kotlin.math.round(km * 1000).toInt()} m" else "${"%.1f".format(java.util.Locale.US, km)} km"
        return "$distance ${compassDirection(startLat, startLng, stayLat, stayLng)} of the start"
    }

    private fun encode(value: String): String = URLEncoder.encode(value, StandardCharsets.UTF_8)

    private fun tag(tags: JSONObject, key: String): String = tags.optString(key).trim().lowercase()

    private fun tagPresent(tags: JSONObject, key: String): Boolean {
        val value = tag(tags, key)
        return value.isNotBlank() && value !in setOf("no", "none", "false", "0")
    }

    fun facilitiesFromTags(tags: JSONObject): List<String> {
        val facilities = mutableListOf<String>()
        val internet = tag(tags, "internet_access")
        if (internet in setOf("wlan", "yes", "wifi", "terminal", "wired") || tagPresent(tags, "wifi")) {
            facilities.add("wifi")
        }
        if (tagPresent(tags, "parking") || tagPresent(tags, "parking:lane") || tag(tags, "amenity") == "parking") {
            facilities.add("parking")
        }
        if (tag(tags, "pets") in setOf("yes", "allowed", "dogs") || tag(tags, "dog") in setOf("yes", "leashed", "outside")) {
            facilities.add("pets")
        }
        if (tagPresent(tags, "swimming_pool") || tagPresent(tags, "pool") || tag(tags, "leisure") == "swimming_pool") {
            facilities.add("pool")
        }
        if (tagPresent(tags, "restaurant") || tagPresent(tags, "breakfast") || tag(tags, "amenity") == "restaurant" || tagPresent(tags, "cuisine")) {
            facilities.add("restaurant")
        }
        if (tagPresent(tags, "air_conditioning")) {
            facilities.add("ac")
        }
        if (tag(tags, "wheelchair") in setOf("yes", "limited", "designated")) {
            facilities.add("wheelchair")
        }
        return facilities
    }

    fun formatDistanceKm(km: Double): String {
        return if (km < 1) "${kotlin.math.round(km * 1000).toInt()} m" else "${"%.1f".format(java.util.Locale.US, km)} km"
    }

    private fun projectKm(lat: Double, lng: Double, originLat: Double, originLng: Double): Pair<Double, Double> {
        val latRad = Math.toRadians(originLat)
        return Pair((lng - originLng) * cos(latRad) * 111.32, (lat - originLat) * 110.574)
    }

    fun distanceToBoundaryKm(stayLat: Double, stayLng: Double, polygons: List<PerimeterPolygon>): Double? {
        var best = Double.POSITIVE_INFINITY
        for (polygon in polygons) {
            val rings = listOf(polygon.outer) + polygon.holes
            for (ring in rings) {
                for (index in ring.indices) {
                    val a = ring[index]
                    val b = ring[(index + 1) % ring.size]
                    val point = projectKm(stayLat, stayLng, stayLat, stayLng)
                    val start = projectKm(a.lat, a.lng, stayLat, stayLng)
                    val end = projectKm(b.lat, b.lng, stayLat, stayLng)
                    val dx = end.first - start.first
                    val dy = end.second - start.second
                    val length2 = dx * dx + dy * dy
                    val distance = if (length2 == 0.0) {
                        kotlin.math.hypot(point.first - start.first, point.second - start.second)
                    } else {
                        val t = (((point.first - start.first) * dx + (point.second - start.second) * dy) / length2).coerceIn(0.0, 1.0)
                        kotlin.math.hypot(point.first - (start.first + t * dx), point.second - (start.second + t * dy))
                    }
                    best = minOf(best, distance)
                }
            }
        }
        return if (best.isFinite()) best else null
    }

    private fun rayRadiusKm(startLat: Double, startLng: Double, stayLat: Double, stayLng: Double, polygons: List<PerimeterPolygon>): Double? {
        val dir = projectKm(stayLat, stayLng, startLat, startLng)
        val dirLen = kotlin.math.hypot(dir.first, dir.second)
        if (dirLen < 0.001) {
            return null
        }
        var bestT = Double.POSITIVE_INFINITY
        for (polygon in polygons) {
            val ring = polygon.outer
            for (index in ring.indices) {
                val a = projectKm(ring[index].lat, ring[index].lng, startLat, startLng)
                val b = projectKm(ring[(index + 1) % ring.size].lat, ring[(index + 1) % ring.size].lng, startLat, startLng)
                val sx = b.first - a.first
                val sy = b.second - a.second
                val denom = dir.first * sy - dir.second * sx
                if (kotlin.math.abs(denom) < 1e-12) {
                    continue
                }
                val t = (a.first * sy - a.second * sx) / denom
                val u = (a.first * dir.second - a.second * dir.first) / denom
                if (t > 0.001 && u in 0.0..1.0 && t < bestT) {
                    bestT = t
                }
            }
        }
        return if (bestT.isFinite()) bestT * dirLen else null
    }

    fun isOnPeriphery(
        stayLat: Double,
        stayLng: Double,
        startLat: Double,
        startLng: Double,
        polygons: List<PerimeterPolygon>,
        fraction: Double = PERIPHERY_FRACTION,
    ): Boolean {
        if (!pointInPolygons(stayLat, stayLng, polygons)) {
            return false
        }
        val fromStart = haversineKm(startLat, startLng, stayLat, stayLng)
        val radius = rayRadiusKm(startLat, startLng, stayLat, stayLng, polygons)
        if (radius != null && radius > 0) {
            return fromStart >= (1 - fraction) * radius
        }
        val edge = distanceToBoundaryKm(stayLat, stayLng, polygons) ?: return false
        return edge <= fraction * maxOf(fromStart, 0.2)
    }

    fun insetRing(ring: List<LatLngPoint>, startLat: Double, startLng: Double, fraction: Double = PERIPHERY_FRACTION): List<LatLngPoint> {
        val scale = 1 - fraction
        return ring.map { point ->
            LatLngPoint(
                startLat + (point.lat - startLat) * scale,
                startLng + (point.lng - startLng) * scale,
            )
        }
    }

    fun defaultTrip(): StayTrip {
        val calendar = java.util.Calendar.getInstance()
        calendar.add(java.util.Calendar.DATE, 1)
        val checkin = "%04d-%02d-%02d".format(calendar.get(java.util.Calendar.YEAR), calendar.get(java.util.Calendar.MONTH) + 1, calendar.get(java.util.Calendar.DATE))
        calendar.add(java.util.Calendar.DATE, 2)
        val checkout = "%04d-%02d-%02d".format(calendar.get(java.util.Calendar.YEAR), calendar.get(java.util.Calendar.MONTH) + 1, calendar.get(java.util.Calendar.DATE))
        return StayTrip(checkin, checkout)
    }

    fun validateDates(checkin: String, checkout: String): String {
        if (!checkin.matches(Regex("""\d{4}-\d{2}-\d{2}""")) || !checkout.matches(Regex("""\d{4}-\d{2}-\d{2}"""))) {
            return "Choose check-in and check-out dates."
        }
        if (checkout <= checkin) {
            return "Check-out must be after check-in."
        }
        return ""
    }

    private fun tripQuery(trip: StayTrip): String {
        val ages = trip.childAges.ifEmpty { List(trip.children) { 8 } }.take(trip.children)
        val ageQuery = ages.joinToString("") { "&age=$it" }
        return "&checkin=${trip.checkin}&checkout=${trip.checkout}&group_adults=${trip.adults}&group_children=${trip.children}&no_rooms=${trip.rooms}$ageQuery"
    }

    fun linksFor(stay: Stay, trip: StayTrip = defaultTrip()): StayLinks {
        val query = listOf(stay.name, stay.area.ifBlank { stay.address }).filter { it.isNotBlank() }.joinToString(" ")
        return StayLinks(
            website = stay.website,
            googleMaps = "https://www.google.com/maps/search/?api=1&query=${encode("${stay.lat},${stay.lng}")}",
            googleHotels = "https://www.google.com/travel/hotels?q=${encode(query)}&dates=${trip.checkin},${trip.checkout}&adults=${trip.adults}&children=${trip.children}&rooms=${trip.rooms}",
            booking = "https://www.booking.com/searchresults.html?ss=${encode(query)}${tripQuery(trip)}",
            airbnb = "https://www.airbnb.com/s/homes?query=${encode(query)}&checkin=${trip.checkin}&checkout=${trip.checkout}&adults=${trip.adults}&children=${trip.children}&rooms=${trip.rooms}",
        )
    }

    fun areaLinks(bounds: Bounds, startLat: Double, startLng: Double, trip: StayTrip = defaultTrip()): Triple<String, String, String> {
        val booking = "https://www.booking.com/searchresults.html?ss=${encode("Accommodation in the reachable area")}" +
            "&latitude=$startLat&longitude=$startLng" +
            "&bounding_box_north=${bounds.north}&bounding_box_south=${bounds.south}" +
            "&bounding_box_east=${bounds.east}&bounding_box_west=${bounds.west}&map=1" +
            tripQuery(trip)
        val airbnb = "https://www.airbnb.com/s/homes?search_by_map=true" +
            "&ne_lat=${bounds.north}&ne_lng=${bounds.east}&sw_lat=${bounds.south}&sw_lng=${bounds.west}" +
            "&checkin=${trip.checkin}&checkout=${trip.checkout}&adults=${trip.adults}&children=${trip.children}&rooms=${trip.rooms}"
        val google = "https://www.google.com/travel/hotels?q=hotels&dates=${trip.checkin},${trip.checkout}&adults=${trip.adults}&children=${trip.children}&rooms=${trip.rooms}"
        return Triple(booking, airbnb, google)
    }

    fun enrich(stay: Stay, startLat: Double, startLng: Double, polygons: List<PerimeterPolygon>, trip: StayTrip): Stay {
        val distance = haversineKm(startLat, startLng, stay.lat, stay.lng)
        val edge = distanceToBoundaryKm(stay.lat, stay.lng, polygons) ?: 0.0
        return stay.copy(
            distanceKm = distance,
            edgeKm = edge,
            fromStart = describeFromStart(stay.lat, stay.lng, startLat, startLng),
            toEdge = "${formatDistanceKm(edge)} from the edge",
            periphery = isOnPeriphery(stay.lat, stay.lng, startLat, startLng, polygons),
            links = linksFor(stay, trip),
        )
    }
}

class AccommodationClient {
    private val endpoints = listOf(
        "https://overpass-api.de/api/interpreter",
        "https://z.overpass-api.de/api/interpreter",
        "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    )

    fun search(
        polygons: List<PerimeterPolygon>,
        startLat: Double,
        startLng: Double,
        typeIds: List<String>,
        keyword: String,
        trip: StayTrip = AccommodationParser.defaultTrip(),
    ): StaySearchResult {
        if (polygons.isEmpty()) {
            throw IsochroneException("Draw a reachable area before searching for accommodation.")
        }
        val bounds = AccommodationParser.boundsOf(polygons)
            ?: throw IsochroneException("The reachable area has no usable boundary.")
        val query = AccommodationParser.buildQuery(bounds, typeIds, keyword)
        var lastError: Exception? = null
        var payload: JSONObject? = null
        for (attempt in 0 until 2) {
            if (attempt > 0) {
                Thread.sleep(1200)
            }
            for (endpoint in endpoints) {
                try {
                    payload = post(endpoint, query)
                    break
                } catch (error: Exception) {
                    lastError = error
                }
            }
            if (payload != null) {
                break
            }
        }
        val body = payload ?: throw IsochroneException(
            "Could not search accommodations: ${lastError?.message ?: "Overpass failed"}",
        )
        val needle = keyword.trim().lowercase()
        val inside = AccommodationParser.staysFromOverpass(body).filter { stay ->
            AccommodationParser.pointInPolygons(stay.lat, stay.lng, polygons) &&
                (needle.isBlank() || "${stay.name} ${stay.typeLabel} ${stay.address} ${stay.area}".lowercase().contains(needle))
        }.sortedBy { AccommodationParser.haversineKm(startLat, startLng, it.lat, it.lng) }
        val shown = inside.map { stay ->
            AccommodationParser.enrich(stay, startLat, startLng, polygons, trip)
        }
        val area = AccommodationParser.areaLinks(bounds, startLat, startLng, trip)
        return StaySearchResult(
            stays = shown,
            totalInside = inside.size,
            bookingArea = area.first,
            airbnbArea = area.second,
            googleHotelsArea = area.third,
        )
    }

    private fun post(url: String, query: String): JSONObject {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 15000
            readTimeout = 45000
            doOutput = true
            setRequestProperty("Content-Type", "application/x-www-form-urlencoded;charset=UTF-8")
            setRequestProperty("Accept", "application/json")
            setRequestProperty("User-Agent", "DriveTimeMap/1.0 (https://michaelady.github.io/DriveTimeMap/)")
        }
        try {
            val body = "data=" + URLEncoder.encode(query, StandardCharsets.UTF_8)
            connection.outputStream.use { stream ->
                stream.write(body.toByteArray(StandardCharsets.UTF_8))
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.let { input ->
                BufferedReader(InputStreamReader(input, StandardCharsets.UTF_8)).use { it.readText() }
            }.orEmpty()
            if (status !in 200..299 || text.isBlank() || !text.trimStart().startsWith("{")) {
                throw IsochroneException("Accommodation search returned HTTP $status.")
            }
            return JSONObject(text)
        } catch (error: SocketTimeoutException) {
            throw IsochroneException("The accommodation search took too long. Try a smaller area or fewer types.")
        } finally {
            connection.disconnect()
        }
    }
}
