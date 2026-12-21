package io.github.michaelady.drivetimemap

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.nio.charset.StandardCharsets

data class LatLngPoint(val lat: Double, val lng: Double)

data class PerimeterPolygon(
    val outer: List<LatLngPoint>,
    val holes: List<List<LatLngPoint>>,
)

data class PerimeterResult(
    val polygons: List<PerimeterPolygon>,
    val source: String,
    val attribution: String,
    val note: String = "",
)

object DriveTimeLimits {
    const val MIN_MINUTES = 5
    const val MAX_MINUTES = 600
    const val DEFAULT_MINUTES = 15
    const val ISOCHRONE_MAX_MINUTES = 60
    const val TRANSIT_MAX_MINUTES = 60
}

class IsochroneException(message: String) : Exception(message)

object IsochroneParser {
    fun normalizeMinutes(raw: String): Int {
        val value = raw.trim().toDoubleOrNull()
            ?: throw IsochroneException("Enter a driving time in minutes.")
        val minutes = kotlin.math.round(value).toInt()
        if (minutes < DriveTimeLimits.MIN_MINUTES || minutes > DriveTimeLimits.MAX_MINUTES) {
            throw IsochroneException(
                "Driving time must be between ${DriveTimeLimits.MIN_MINUTES} minutes and 10 hours.",
            )
        }
        return minutes
    }

    fun combineHoursAndMinutes(hoursRaw: String, minutesRaw: String): Int {
        val hours = hoursRaw.trim().toIntOrNull()
            ?: throw IsochroneException("Enter the driving time in hours and minutes.")
        val minutes = minutesRaw.trim().toIntOrNull()
            ?: throw IsochroneException("Enter the driving time in hours and minutes.")
        if (hours < 0 || minutes < 0 || minutes > 59) {
            throw IsochroneException("Hours must be a whole number and minutes must be from 0 to 59.")
        }
        return normalizeMinutes((hours * 60 + minutes).toString())
    }

    fun formatDriveTime(totalMinutes: Int): String {
        val hours = totalMinutes / 60
        val minutes = totalMinutes % 60
        if (hours == 0) {
            return "$minutes minute${if (minutes == 1) "" else "s"}"
        }
        if (minutes == 0) {
            return "$hours hour${if (hours == 1) "" else "s"}"
        }
        return "$hours hour${if (hours == 1) "" else "s"} $minutes minute${if (minutes == 1) "" else "s"}"
    }

    fun destinationPoint(lat: Double, lon: Double, bearingDeg: Double, distanceKm: Double): LatLngPoint {
        val radiusKm = 6371.0
        val bearing = Math.toRadians(bearingDeg)
        val lat1 = Math.toRadians(lat)
        val lon1 = Math.toRadians(lon)
        val angular = distanceKm / radiusKm
        val lat2 = kotlin.math.asin(
            kotlin.math.sin(lat1) * kotlin.math.cos(angular) +
                kotlin.math.cos(lat1) * kotlin.math.sin(angular) * kotlin.math.cos(bearing),
        )
        val lon2 = lon1 + kotlin.math.atan2(
            kotlin.math.sin(bearing) * kotlin.math.sin(angular) * kotlin.math.cos(lat1),
            kotlin.math.cos(angular) - kotlin.math.sin(lat1) * kotlin.math.sin(lat2),
        )
        val lng = ((Math.toDegrees(lon2) + 540.0) % 360.0) - 180.0
        return LatLngPoint(Math.toDegrees(lat2), lng)
    }

    fun polygonsFromGeoJson(payload: JSONObject): List<PerimeterPolygon> {
        val geometries = mutableListOf<JSONObject>()
        when (payload.optString("type")) {
            "FeatureCollection" -> {
                val features = payload.optJSONArray("features") ?: JSONArray()
                for (index in 0 until features.length()) {
                    val feature = features.optJSONObject(index) ?: continue
                    feature.optJSONObject("geometry")?.let { geometries.add(it) }
                }
            }
            "Feature" -> payload.optJSONObject("geometry")?.let { geometries.add(it) }
            "Polygon", "MultiPolygon" -> geometries.add(payload)
        }

        val polygons = mutableListOf<PerimeterPolygon>()
        for (geometry in geometries) {
            when (geometry.optString("type")) {
                "Polygon" -> polygonFromCoordinates(geometry.optJSONArray("coordinates"))?.let { polygons.add(it) }
                "MultiPolygon" -> {
                    val parts = geometry.optJSONArray("coordinates") ?: continue
                    for (index in 0 until parts.length()) {
                        polygonFromCoordinates(parts.optJSONArray(index))?.let { polygons.add(it) }
                    }
                }
            }
        }
        return polygons
    }

    private fun polygonFromCoordinates(coordinates: JSONArray?): PerimeterPolygon? {
        if (coordinates == null || coordinates.length() == 0) {
            return null
        }
        val outer = ringToPoints(coordinates.optJSONArray(0)) ?: return null
        val holes = mutableListOf<List<LatLngPoint>>()
        for (index in 1 until coordinates.length()) {
            ringToPoints(coordinates.optJSONArray(index))?.let { holes.add(it) }
        }
        return PerimeterPolygon(outer, holes)
    }

    private fun ringToPoints(ring: JSONArray?): List<LatLngPoint>? {
        if (ring == null || ring.length() < 4) {
            return null
        }
        val points = mutableListOf<LatLngPoint>()
        for (index in 0 until ring.length()) {
            val pair = ring.optJSONArray(index) ?: return null
            if (pair.length() < 2) {
                return null
            }
            val lng = pair.optDouble(0, Double.NaN)
            val lat = pair.optDouble(1, Double.NaN)
            if (lat.isNaN() || lng.isNaN() || lat !in -90.0..90.0 || lng !in -180.0..180.0) {
                return null
            }
            points.add(LatLngPoint(lat, lng))
        }
        return points
    }

    fun convexHull(points: List<LatLngPoint>): List<LatLngPoint> {
        val unique = mutableListOf<LatLngPoint>()
        val seen = mutableSetOf<String>()
        for (point in points) {
            val key = "${"%.5f".format(point.lat)},${"%.5f".format(point.lng)}"
            if (seen.add(key)) {
                unique.add(point)
            }
        }
        if (unique.size < 3) {
            return emptyList()
        }
        unique.sortWith(compareBy<LatLngPoint> { it.lng }.thenBy { it.lat })
        fun cross(origin: LatLngPoint, a: LatLngPoint, b: LatLngPoint): Double {
            return (a.lng - origin.lng) * (b.lat - origin.lat) - (a.lat - origin.lat) * (b.lng - origin.lng)
        }
        val lower = mutableListOf<LatLngPoint>()
        for (point in unique) {
            while (lower.size >= 2 && cross(lower[lower.size - 2], lower[lower.size - 1], point) <= 0.0) {
                lower.removeAt(lower.size - 1)
            }
            lower.add(point)
        }
        val upper = mutableListOf<LatLngPoint>()
        for (index in unique.size - 1 downTo 0) {
            val point = unique[index]
            while (upper.size >= 2 && cross(upper[upper.size - 2], upper[upper.size - 1], point) <= 0.0) {
                upper.removeAt(upper.size - 1)
            }
            upper.add(point)
        }
        lower.removeAt(lower.size - 1)
        upper.removeAt(upper.size - 1)
        val hull = lower + upper
        if (hull.size < 3) {
            return emptyList()
        }
        return hull + hull.first()
    }

    fun errorMessage(payload: JSONObject?, fallback: String): String {
        if (payload == null) {
            return fallback
        }
        val error = payload.opt("error")
        if (error is String && error.isNotBlank()) {
            return error
        }
        if (error is JSONObject) {
            val message = error.optString("message")
            if (message.isNotBlank()) {
                return message
            }
        }
        val message = payload.optString("message")
        return message.ifBlank { fallback }
    }
}

class IsochroneClient(
    private val valhallaUrl: String = BuildConfig.VALHALLA_ISOCHRONE_URL,
    private val openRouteServiceApiKey: String = BuildConfig.OPENROUTESERVICE_API_KEY,
) {
    fun fetch(lat: Double, lon: Double, minutes: Int, mode: String = "drive"): PerimeterResult {
        if (lat !in -90.0..90.0 || lon !in -180.0..180.0) {
            throw IsochroneException("Choose a valid starting point on the map.")
        }
        if (minutes < DriveTimeLimits.MIN_MINUTES || minutes > DriveTimeLimits.MAX_MINUTES) {
            throw IsochroneException(
                "Travel time must be between ${DriveTimeLimits.MIN_MINUTES} minutes and 10 hours.",
            )
        }
        val travelMode = normalizeMode(mode)
        if (travelMode == "transit") {
            return requestTransitPerimeter(lat, lon, minutes)
        }

        if (minutes > DriveTimeLimits.ISOCHRONE_MAX_MINUTES) {
            return requestSampledPerimeter(lat, lon, minutes, travelMode)
        }

        val orsKey = openRouteServiceApiKey.trim()
        if (travelMode == "drive" && orsKey.isNotEmpty()) {
            try {
                return requestOpenRouteService(lat, lon, minutes, orsKey)
            } catch (_: Exception) {
                // Fall through to the public Valhalla service.
            }
        }
        return requestValhalla(lat, lon, minutes, travelMode)
    }

    private fun normalizeMode(mode: String): String {
        return when (mode.trim().lowercase()) {
            "bike", "bicycle" -> "bike"
            "transit", "public", "train" -> "transit"
            else -> "drive"
        }
    }

    private fun requestValhalla(lat: Double, lon: Double, minutes: Int, mode: String): PerimeterResult {
        val bike = mode == "bike"
        val body = JSONObject()
            .put("locations", JSONArray().put(JSONObject().put("lat", lat).put("lon", lon)))
            .put("costing", if (bike) "bicycle" else "auto")
            .put("contours", JSONArray().put(JSONObject().put("time", minutes)))
            .put("polygons", true)
            .put("denoise", 0.35)
            .put("generalize", 40)
        val payload = postJson(valhallaUrl, body, emptyMap())
        val polygons = IsochroneParser.polygonsFromGeoJson(payload)
        if (polygons.isEmpty()) {
            throw IsochroneException("The drive-time service returned no reachable area for this point.")
        }
        return PerimeterResult(
            polygons = polygons,
            source = "valhalla",
            attribution = if (bike) {
                "Bike-time area © OpenStreetMap contributors, routed by Valhalla"
            } else {
                "Drive-time area © OpenStreetMap contributors, routed by Valhalla"
            },
        )
    }

    private fun requestTransitPerimeter(lat: Double, lon: Double, minutes: Int): PerimeterResult {
        if (minutes > DriveTimeLimits.TRANSIT_MAX_MINUTES) {
            throw IsochroneException(
                "Public transport areas longer than 60 minutes cannot be computed with the free public transit service. Choose 60 minutes or less, or switch to driving or bike.",
            )
        }
        val url = "https://api.transitous.org/api/v6/one-to-all?one=$lat,$lon&maxTravelTime=$minutes"
        val payload = getJson(url)
        val reachable = payload.optJSONArray("all") ?: JSONArray()
        val connected = mutableListOf<LatLngPoint>()
        for (index in 0 until reachable.length()) {
            val item = reachable.optJSONObject(index) ?: continue
            if (item.optInt("k", 0) < 1) {
                continue
            }
            val place = item.optJSONObject("place") ?: continue
            val placeLat = place.optDouble("lat", Double.NaN)
            val placeLon = place.optDouble("lon", Double.NaN)
            if (placeLat in -90.0..90.0 && placeLon in -180.0..180.0) {
                connected.add(LatLngPoint(placeLat, placeLon))
            }
        }
        if (connected.size < 3) {
            throw IsochroneException(
                "Public transport could not be computed for this start. The free transit service returned no usable train or public transport connections here. No driving or bike area was drawn.",
            )
        }
        val hull = IsochroneParser.convexHull(listOf(LatLngPoint(lat, lon)) + connected)
        if (hull.size < 4) {
            throw IsochroneException(
                "Public transport could not be computed for this start. The reachable stops did not form a usable perimeter. No driving or bike area was drawn.",
            )
        }
        return PerimeterResult(
            polygons = listOf(PerimeterPolygon(outer = hull, holes = emptyList())),
            source = "transitous",
            attribution = "Public transport area © OpenStreetMap contributors and Transitous. The outline is the outer edge of places reachable by public transport and walking connections.",
            note = "This public transport perimeter is the outer edge of places the free Transitous service says are reachable, including walking connections. It is not a driving area.",
        )
    }

    private fun requestOpenRouteService(
        lat: Double,
        lon: Double,
        minutes: Int,
        apiKey: String,
    ): PerimeterResult {
        val body = JSONObject()
            .put("locations", JSONArray().put(JSONArray().put(lon).put(lat)))
            .put("range", JSONArray().put(minutes * 60))
            .put("range_type", "time")
        val payload = postJson(
            "https://api.openrouteservice.org/v2/isochrones/driving-car",
            body,
            mapOf(
                "Authorization" to apiKey,
                "Accept" to "application/json, application/geo+json",
            ),
        )
        val polygons = IsochroneParser.polygonsFromGeoJson(payload)
        if (polygons.isEmpty()) {
            throw IsochroneException("OpenRouteService returned no reachable area for this point.")
        }
        return PerimeterResult(
            polygons = polygons,
            source = "openrouteservice",
            attribution = "Drive-time area © OpenStreetMap contributors, © openrouteservice",
        )
    }

    private fun postJson(url: String, body: JSONObject, headers: Map<String, String>): JSONObject {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 15000
            readTimeout = 30000
            doOutput = true
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("X-Client-Id", "drivetimemap.michaelady.github.io")
            headers.forEach { (name, value) -> setRequestProperty(name, value) }
        }
        try {
            connection.outputStream.use { stream ->
                stream.write(body.toString().toByteArray(StandardCharsets.UTF_8))
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.let { input ->
                BufferedReader(InputStreamReader(input, StandardCharsets.UTF_8)).use { it.readText() }
            }.orEmpty()
            val payload = if (text.isBlank()) JSONObject() else JSONObject(text)
            if (status !in 200..299) {
                throw IsochroneException(
                    IsochroneParser.errorMessage(payload, "Drive-time service returned HTTP $status."),
                )
            }
            return payload
        } catch (error: SocketTimeoutException) {
            throw IsochroneException(
                "The drive-time service took too long to answer. Try again, or choose a shorter driving time.",
            )
        } finally {
            connection.disconnect()
        }
    }

    private data class SamplePoint(
        val bearingIndex: Int,
        val ring: Int,
        val distanceKm: Double,
        val lat: Double,
        val lng: Double,
        val durationSeconds: Double? = null,
        val snapped: LatLngPoint? = null,
    )

    private fun requestSampledPerimeter(lat: Double, lon: Double, minutes: Int, mode: String): PerimeterResult {
        val bike = mode == "bike"
        val bearings = if (minutes > 180) 40 else 48
        val rings = if (minutes > 240) 10 else 8
        val radiusKm = if (bike) {
            minOf(320.0, (minutes / 60.0) * 28.0)
        } else {
            minOf(1200.0, (minutes / 60.0) * 120.0)
        }
        val samples = mutableListOf<SamplePoint>()
        for (ring in 1..rings) {
            val distanceKm = radiusKm * ring / rings
            for (bearingIndex in 0 until bearings) {
                val point = IsochroneParser.destinationPoint(
                    lat,
                    lon,
                    bearingIndex * 360.0 / bearings,
                    distanceKm,
                )
                samples.add(SamplePoint(bearingIndex, ring, distanceKm, point.lat, point.lng))
            }
        }

        val filled = fillSampleDurations(lat, lon, samples, bike)
        val limitSeconds = minutes * 60.0
        val reachedSearchEdge = filled.any { sample ->
            sample.ring == rings &&
                sample.durationSeconds != null &&
                sample.durationSeconds <= limitSeconds
        }
        if (reachedSearchEdge) {
            throw IsochroneException(
                if (bike) {
                    "The sampled bike search reached its distance limit before the travel time ran out, so the area would be incomplete."
                } else {
                    "The sampled road search reached its distance limit before the driving time ran out, so the area would be incomplete."
                },
            )
        }
        val polygon = boundaryFromSamples(filled, limitSeconds)
            ?: throw IsochroneException(
                if (bike) {
                    "The bike network around this start did not produce a usable perimeter for that travel time."
                } else {
                    "The road network around this start did not produce a usable perimeter for that driving time."
                },
            )
        return PerimeterResult(
            polygons = listOf(polygon),
            source = "osrm-sampled",
            attribution = if (bike) {
                "Bike-time area © OpenStreetMap contributors, routed by OSRM. Times over 60 minutes use sampled bike times."
            } else {
                "Drive-time area © OpenStreetMap contributors, routed by OSRM. Times over 60 minutes use sampled road drive times."
            },
            note = if (bike) {
                "Times over 60 minutes cannot use the public isochrone services. This perimeter follows sampled OpenStreetMap bike times, not a plain circle."
            } else {
                "Times over 60 minutes cannot use the public isochrone services. This perimeter follows sampled OpenStreetMap driving times, not a plain circle."
            },
        )
    }

    private fun fillSampleDurations(lat: Double, lon: Double, samples: List<SamplePoint>, bike: Boolean): List<SamplePoint> {
        val bases = if (bike) {
            listOf(
                "https://routing.openstreetmap.de/routed-bike/table/v1/bike/",
                "https://router.project-osrm.org/table/v1/bike/",
            )
        } else {
            listOf(
                "https://routing.openstreetmap.de/routed-car/table/v1/driving/",
                "https://router.project-osrm.org/table/v1/driving/",
            )
        }
        val filled = samples.toMutableList()
        var preferredBase: String? = null
        var offset = 0
        val deadlineMs = System.currentTimeMillis() + 120_000
        while (offset < filled.size) {
            if (System.currentTimeMillis() > deadlineMs) {
                throw IsochroneException(
                    "The long-drive request took too long. Try again, or choose a shorter driving time.",
                )
            }
            val end = minOf(filled.size, offset + 70)
            val chunk = filled.subList(offset, end)
            var lastError: Exception? = null
            var chunkFilled: List<SamplePoint>? = null
            val candidates = if (preferredBase != null) listOf(preferredBase) else bases
            for (base in candidates) {
                try {
                    chunkFilled = requestOsrmTable(base, lat, lon, chunk)
                    preferredBase = base
                    break
                } catch (error: Exception) {
                    lastError = error
                }
            }
            if (chunkFilled == null) {
                throw IsochroneException(
                    "Could not compute route times above 60 minutes: ${lastError?.message ?: "routing service failed"}",
                )
            }
            for (index in chunkFilled.indices) {
                filled[offset + index] = chunkFilled[index]
            }
            offset = end
        }
        return filled
    }

    private fun requestOsrmTable(
        baseUrl: String,
        lat: Double,
        lon: Double,
        points: List<SamplePoint>,
    ): List<SamplePoint> {
        val coords = mutableListOf("%.5f,%.5f".format(java.util.Locale.US, lon, lat))
        points.forEach { point ->
            coords.add("%.5f,%.5f".format(java.util.Locale.US, point.lng, point.lat))
        }
        val url = baseUrl + coords.joinToString(";") + "?sources=0&annotations=duration"
        val payload = getJson(url)
        if (payload.optString("code") != "Ok") {
            throw IsochroneException(IsochroneParser.errorMessage(payload, "Road-time service did not return drive times."))
        }
        val durations = payload.optJSONArray("durations")?.optJSONArray(0)
            ?: throw IsochroneException("The road-time service returned an incomplete set of drive times.")
        val destinations = payload.optJSONArray("destinations")
            ?: throw IsochroneException("The road-time service returned an incomplete set of drive times.")
        if (durations.length() != points.size + 1 || destinations.length() != points.size + 1) {
            throw IsochroneException("The road-time service returned an incomplete set of drive times.")
        }
        return points.mapIndexed { index, point ->
            val durationValue = durations.opt(index + 1)
            val duration = if (durationValue is Number) durationValue.toDouble() else null
            val location = destinations.optJSONObject(index + 1)?.optJSONArray("location")
            val snapped = if (location != null && location.length() >= 2) {
                LatLngPoint(location.optDouble(1), location.optDouble(0))
            } else {
                LatLngPoint(point.lat, point.lng)
            }
            point.copy(durationSeconds = duration, snapped = snapped)
        }
    }

    private fun boundaryFromSamples(samples: List<SamplePoint>, limitSeconds: Double): PerimeterPolygon? {
        val byBearing = samples.groupBy { it.bearingIndex }.toSortedMap()
        val boundary = mutableListOf<LatLngPoint>()
        for ((_, rowsUnsorted) in byBearing) {
            val rows = rowsUnsorted.sortedWith(compareBy<SamplePoint> { it.ring }.thenBy { it.distanceKm })
            var chosen: SamplePoint? = null
            for (row in rows) {
                val duration = row.durationSeconds
                if (duration != null && duration <= limitSeconds && row.snapped != null) {
                    chosen = row
                } else if (chosen != null) {
                    val chosenDuration = chosen.durationSeconds
                    val nextDuration = row.durationSeconds
                    val chosenSnap = chosen.snapped
                    val nextSnap = row.snapped
                    if (
                        chosenDuration != null &&
                        nextDuration != null &&
                        nextDuration > limitSeconds &&
                        chosenSnap != null &&
                        nextSnap != null &&
                        chosenDuration < nextDuration
                    ) {
                        val fraction = (limitSeconds - chosenDuration) / (nextDuration - chosenDuration)
                        chosen = chosen.copy(
                            snapped = LatLngPoint(
                                chosenSnap.lat + (nextSnap.lat - chosenSnap.lat) * fraction,
                                chosenSnap.lng + (nextSnap.lng - chosenSnap.lng) * fraction,
                            ),
                        )
                    }
                    break
                }
            }
            chosen?.snapped?.let { boundary.add(it) }
        }
        if (boundary.size < 12) {
            return null
        }
        boundary.add(boundary.first())
        return PerimeterPolygon(boundary, emptyList())
    }

    private fun getJson(url: String): JSONObject {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 15000
            readTimeout = 45000
            setRequestProperty("Accept", "application/json")
            setRequestProperty("User-Agent", "DriveTimeMap/1.0 (https://michaelady.github.io/DriveTimeMap/)")
        }
        try {
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.let { input ->
                BufferedReader(InputStreamReader(input, StandardCharsets.UTF_8)).use { it.readText() }
            }.orEmpty()
            val payload = if (text.isBlank()) JSONObject() else JSONObject(text)
            if (status !in 200..299) {
                throw IsochroneException(
                    IsochroneParser.errorMessage(payload, "Road-time service returned HTTP $status."),
                )
            }
            return payload
        } catch (error: SocketTimeoutException) {
            throw IsochroneException(
                "The road-time service took too long to answer. Try again, or choose a shorter driving time.",
            )
        } finally {
            connection.disconnect()
        }
    }
}
