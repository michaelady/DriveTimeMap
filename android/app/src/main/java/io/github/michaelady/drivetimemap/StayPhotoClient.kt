package io.github.michaelady.drivetimemap

import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

data class StayPhoto(val url: String, val source: String)

class StayPhotoClient {
    fun resolve(stays: List<Stay>): Map<String, StayPhoto> {
        val photos = mutableMapOf<String, StayPhoto>()
        val wikiIds = mutableListOf<String>()
        val fileTitles = mutableListOf<String>()
        for (stay in stays) {
            if (isDirectImage(stay.image)) {
                photos[stay.id] = StayPhoto(stay.image, "OpenStreetMap image")
                continue
            }
            commonsFile(stay.wikimediaCommons).ifBlank { commonsFile(stay.image) }.takeIf { it.isNotBlank() }?.let { fileTitles.add(it) }
            if (stay.wikidata.isNotBlank()) {
                wikiIds.add(stay.wikidata)
            }
        }
        val wiki = runCatching { wikidataPhotos(wikiIds.distinct()) }.getOrDefault(emptyMap())
        wiki.values.mapNotNull { it.first.takeIf(String::isNotBlank) }.forEach { fileTitles.add(it) }
        val thumbs = runCatching { commonsThumbs(fileTitles.distinct()) }.getOrDefault(emptyMap())
        for (stay in stays) {
            if (photos.containsKey(stay.id)) {
                continue
            }
            val wikiInfo = wiki[stay.wikidata]
            val title = wikiInfo?.first?.ifBlank { null } ?: commonsFile(stay.wikimediaCommons).ifBlank { commonsFile(stay.image) }
            val thumb = thumbs[title]
            if (!thumb.isNullOrBlank()) {
                photos[stay.id] = StayPhoto(thumb, "Wikimedia Commons")
            }
        }
        for (stay in stays) {
            if (photos.containsKey(stay.id)) {
                continue
            }
            val category = commonsCategory(stay.wikimediaCommons).ifBlank { wiki[stay.wikidata]?.second.orEmpty() }
            if (category.isBlank()) {
                continue
            }
            val thumb = runCatching { categoryThumb(category) }.getOrDefault("")
            if (thumb.isNotBlank()) {
                photos[stay.id] = StayPhoto(thumb, "Wikimedia Commons")
            }
        }
        for (stay in stays) {
            if (photos.containsKey(stay.id)) {
                continue
            }
            val publicPhoto = runCatching { publicPhoto(stay) }.getOrNull()
            if (publicPhoto != null) {
                photos[stay.id] = publicPhoto
            }
        }
        return photos
    }

    fun mapTileUrl(lat: Double, lng: Double, zoom: Int = 15): String {
        val scale = 1 shl zoom
        val x = kotlin.math.floor(((lng + 180.0) / 360.0) * scale).toInt()
        val latRad = Math.toRadians(lat)
        val y = kotlin.math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * scale).toInt()
        return "https://tile.openstreetmap.org/$zoom/$x/$y.png"
    }

    fun mapPinFraction(lat: Double, lng: Double, zoom: Int = 15): Pair<Float, Float> {
        val scale = 1 shl zoom
        val x = ((lng + 180.0) / 360.0) * scale
        val latRad = Math.toRadians(lat)
        val y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * scale
        return Pair((x - kotlin.math.floor(x)).toFloat(), (y - kotlin.math.floor(y)).toFloat())
    }

    private fun publicPhoto(stay: Stay): StayPhoto? {
        if (stay.name.startsWith("Unnamed", ignoreCase = true)) {
            return null
        }
        wikidataNamePhoto(stay)?.let { return it }
        wikipediaNearbyPhoto(stay)?.let { return it }
        return commonsNearbyPhoto(stay)
    }

    private fun wikidataNamePhoto(stay: Stay): StayPhoto? {
        if (stay.name.startsWith("Unnamed", ignoreCase = true)) {
            return null
        }
        val search = JSONObject(get("https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encode(stay.name)}&language=en&limit=4&format=json"))
        val results = search.optJSONArray("search") ?: return null
        val ids = mutableListOf<String>()
        for (index in 0 until results.length()) {
            results.optJSONObject(index)?.optString("id")?.takeIf { it.isNotBlank() }?.let { ids.add(it) }
        }
        if (ids.isEmpty()) {
            return null
        }
        val entities = JSONObject(get("https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encode(ids.joinToString("|"))}&props=claims|labels|descriptions&languages=en|fr|de&format=json"))
            .optJSONObject("entities") ?: return null
        for (id in ids) {
            val entity = entities.optJSONObject(id) ?: continue
            val labels = entity.optJSONObject("labels") ?: JSONObject()
            val descriptions = entity.optJSONObject("descriptions") ?: JSONObject()
            val descriptionText = descriptions.keys().asSequence().joinToString(" ") { key ->
                descriptions.optJSONObject(key)?.optString("value").orEmpty()
            }
            val labelMatch = labels.keys().asSequence().any { key ->
                val label = labels.optJSONObject(key)?.optString("value").orEmpty()
                photoCandidateOk(stay.name, label, "$label $descriptionText")
            }
            if (!labelMatch) {
                continue
            }
            val coord = entity.optJSONObject("claims")?.optJSONArray("P625")?.optJSONObject(0)
                ?.optJSONObject("mainsnak")?.optJSONObject("datavalue")?.optJSONObject("value") ?: continue
            val distance = AccommodationParser.haversineKm(stay.lat, stay.lng, coord.optDouble("latitude"), coord.optDouble("longitude"))
            if (distance > 1.2) {
                continue
            }
            val filename = entity.optJSONObject("claims")?.optJSONArray("P18")?.optJSONObject(0)
                ?.optJSONObject("mainsnak")?.optJSONObject("datavalue")?.optString("value").orEmpty()
            if (filename.isBlank()) {
                continue
            }
            val title = commonsFile(filename).ifBlank { "File:$filename" }
            val thumb = commonsThumbs(listOf(title))[title]
            if (!thumb.isNullOrBlank()) {
                return StayPhoto(thumb, "Wikidata")
            }
        }
        return null
    }

    private fun wikipediaNearbyPhoto(stay: Stay): StayPhoto? {
        for (host in listOf("https://en.wikipedia.org/w/api.php", "https://fr.wikipedia.org/w/api.php")) {
            val url = "$host?action=query&generator=geosearch&ggscoord=${stay.lat}|${stay.lng}&ggsradius=500&ggslimit=6&prop=pageimages|coordinates|description&piprop=thumbnail&pithumbsize=640&format=json"
            val pages = JSONObject(get(url)).optJSONObject("query")?.optJSONObject("pages") ?: continue
            val keys = pages.keys()
            while (keys.hasNext()) {
                val page = pages.optJSONObject(keys.next()) ?: continue
                val thumb = page.optJSONObject("thumbnail")?.optString("source").orEmpty()
                if (thumb.isNotBlank() && photoCandidateOk(stay.name, page.optString("title"), page.optString("description"))) {
                    return StayPhoto(thumb, "Wikipedia")
                }
            }
        }
        return null
    }

    private fun commonsNearbyPhoto(stay: Stay): StayPhoto? {
        val url = "https://commons.wikimedia.org/w/api.php?action=query&list=geosearch&gscoord=${stay.lat}|${stay.lng}&gsradius=350&gslimit=8&format=json"
        val hits = JSONObject(get(url)).optJSONObject("query")?.optJSONArray("geosearch") ?: return null
        val titles = mutableListOf<String>()
        for (index in 0 until hits.length()) {
            val title = hits.optJSONObject(index)?.optString("title").orEmpty()
            if (StayPlacesClient.namesMatch(stay.name, title.removePrefix("File:"))) {
                titles.add(title)
            }
        }
        if (titles.isEmpty()) {
            return null
        }
        val thumb = commonsThumbs(titles.take(2))[titles.first()]
        return if (thumb.isNullOrBlank()) null else StayPhoto(thumb, "Wikimedia Commons")
    }

    private fun photoCandidateOk(stayName: String, candidate: String, description: String): Boolean {
        if (!StayPlacesClient.namesMatch(stayName, candidate)) {
            return false
        }
        val lodging = Regex("""\b(hotel|hôtel|hostel|motel|camping|campsite|campground|guesthouse|guest house|auberge|pension|inn)\b""", RegexOption.IGNORE_CASE)
        if (description.isNotBlank() && !lodging.containsMatchIn(description) &&
            Regex("archaeolog|neolithic|bronze age|settlement|museum|restaurant|theat(?:er|re)|church|cathedral|mountain pass|castle|château|monument|thoroughfare|concert hall|heritage site", RegexOption.IGNORE_CASE).containsMatchIn(description)
        ) {
            return false
        }
        if (lodging.containsMatchIn(stayName) && !lodging.containsMatchIn(candidate) && !lodging.containsMatchIn(description)) {
            return false
        }
        return true
    }

    private fun isDirectImage(value: String): Boolean {
        val raw = value.trim()
        if (!raw.startsWith("https://")) {
            return false
        }
        if (Regex("photos\\.app\\.goo\\.gl|booking\\.com|airbnb\\.", RegexOption.IGNORE_CASE).containsMatchIn(raw)) {
            return false
        }
        return Regex("""\.(jpe?g|png|webp|gif)(\?|$)""", RegexOption.IGNORE_CASE).containsMatchIn(raw) ||
            raw.contains("upload.wikimedia.org")
    }

    private fun commonsFile(value: String): String {
        val raw = value.trim()
        if (raw.startsWith("File:", ignoreCase = true)) {
            return "File:${raw.substring(5).trim()}"
        }
        if (raw.matches(Regex(""".+\.(jpe?g|png|webp|gif|svg)""", RegexOption.IGNORE_CASE)) && !raw.startsWith("http") && !raw.startsWith("Category:", true)) {
            return "File:$raw"
        }
        return ""
    }

    private fun commonsCategory(value: String): String {
        val raw = value.trim()
        return if (raw.startsWith("Category:", ignoreCase = true)) "Category:${raw.substring(9).trim()}" else ""
    }

    private fun wikidataPhotos(ids: List<String>): Map<String, Pair<String, String>> {
        val found = mutableMapOf<String, Pair<String, String>>()
        ids.chunked(40).forEach { group ->
            val url = "https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encode(group.joinToString("|"))}&props=claims|sitelinks&sitefilter=commonswiki&format=json"
            val payload = JSONObject(get(url))
            val entities = payload.optJSONObject("entities") ?: return@forEach
            for (id in group) {
                val entity = entities.optJSONObject(id) ?: continue
                val claims = entity.optJSONObject("claims")
                val p18 = claims?.optJSONArray("P18")?.optJSONObject(0)?.optJSONObject("mainsnak")?.optJSONObject("datavalue")?.optString("value").orEmpty()
                val commons = entity.optJSONObject("sitelinks")?.optJSONObject("commonswiki")?.optString("title").orEmpty()
                found[id] = Pair(if (p18.isBlank()) "" else commonsFile(p18).ifBlank { "File:$p18" }, commonsCategory(commons))
            }
        }
        return found
    }

    private fun commonsThumbs(titles: List<String>): Map<String, String> {
        val found = mutableMapOf<String, String>()
        titles.filter { it.isNotBlank() }.chunked(40).forEach { group ->
            val url = "https://commons.wikimedia.org/w/api.php?action=query&titles=${encode(group.joinToString("|"))}&prop=imageinfo&iiprop=url&iiurlwidth=640&format=json"
            val pages = JSONObject(get(url)).optJSONObject("query")?.optJSONObject("pages") ?: return@forEach
            val keys = pages.keys()
            while (keys.hasNext()) {
                val page = pages.optJSONObject(keys.next()) ?: continue
                val info = page.optJSONArray("imageinfo")?.optJSONObject(0) ?: continue
                val thumb = info.optString("thumburl").ifBlank { info.optString("url") }
                val title = page.optString("title")
                if (title.isNotBlank() && thumb.isNotBlank()) {
                    found[title] = thumb
                }
            }
        }
        return found
    }

    private fun categoryThumb(category: String): String {
        val url = "https://commons.wikimedia.org/w/api.php?action=query&generator=categorymembers&gcmtitle=${encode(category)}&gcmtype=file&gcmlimit=4&prop=imageinfo&iiprop=url|mime&iiurlwidth=640&format=json"
        val pages = JSONObject(get(url)).optJSONObject("query")?.optJSONObject("pages") ?: return ""
        val keys = pages.keys()
        while (keys.hasNext()) {
            val page = pages.optJSONObject(keys.next()) ?: continue
            val info = page.optJSONArray("imageinfo")?.optJSONObject(0) ?: continue
            val mime = info.optString("mime")
            val thumb = info.optString("thumburl").ifBlank { info.optString("url") }
            if (thumb.isNotBlank() && (mime.isBlank() || mime.startsWith("image/")) && !mime.contains("svg")) {
                return thumb
            }
        }
        return ""
    }

    private fun encode(value: String): String = URLEncoder.encode(value, StandardCharsets.UTF_8)

    private fun get(url: String): String {
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 15000
            readTimeout = 20000
            setRequestProperty("Accept", "application/json")
            setRequestProperty("User-Agent", "DriveTimeMap/1.0 (https://michaelady.github.io/DriveTimeMap/)")
        }
        try {
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.let { input ->
                BufferedReader(InputStreamReader(input, StandardCharsets.UTF_8)).use { it.readText() }
            }.orEmpty()
            if (status !in 200..299 || text.isBlank()) {
                throw IsochroneException("Photo lookup returned HTTP $status.")
            }
            return text
        } finally {
            connection.disconnect()
        }
    }
}
