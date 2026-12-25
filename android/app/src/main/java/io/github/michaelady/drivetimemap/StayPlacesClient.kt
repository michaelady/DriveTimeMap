package io.github.michaelady.drivetimemap

import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets

data class NearbyPlace(
    val name: String,
    val lat: Double,
    val lng: Double,
    val rating: Double,
    val reviewCount: Int,
    val photoName: String,
)

class StayPlacesClient {
    private val cache = mutableMapOf<String, List<NearbyPlace>>()
    var quotaBlocked = false
        private set

    fun lookup(apiKey: String, lat: Double, lng: Double, radiusMeters: Int, includeCamping: Boolean): List<NearbyPlace> {
        if (apiKey.isBlank() || quotaBlocked) {
            return emptyList()
        }
        val lodging = search(apiKey, lat, lng, radiusMeters, "lodging")
        val camping = if (includeCamping && !quotaBlocked) search(apiKey, lat, lng, radiusMeters, "campground") else emptyList()
        return lodging + camping
    }

    fun match(stay: Stay, places: List<NearbyPlace>): NearbyPlace? {
        var best: NearbyPlace? = null
        var bestKm = Double.POSITIVE_INFINITY
        val unnamed = stay.name.startsWith("Unnamed", ignoreCase = true)
        for (place in places) {
            val km = AccommodationParser.haversineKm(stay.lat, stay.lng, place.lat, place.lng)
            if (km > 0.18 || km >= bestKm) {
                continue
            }
            if (unnamed && km > 0.05) {
                continue
            }
            if (!unnamed && !namesClose(stay.name, place.name)) {
                continue
            }
            best = place
            bestKm = km
        }
        return best
    }

    private fun search(apiKey: String, lat: Double, lng: Double, radiusMeters: Int, type: String): List<NearbyPlace> {
        val key = "$type:${"%.3f".format(java.util.Locale.US, lat)},${"%.3f".format(java.util.Locale.US, lng)},$radiusMeters"
        cache[key]?.let { return it }
        val body = JSONObject()
            .put("includedTypes", org.json.JSONArray().put(type))
            .put("maxResultCount", 20)
            .put(
                "locationRestriction",
                JSONObject().put(
                    "circle",
                    JSONObject()
                        .put("center", JSONObject().put("latitude", lat).put("longitude", lng))
                        .put("radius", radiusMeters.toDouble()),
                ),
            )
        val connection = (URL("https://places.googleapis.com/v1/places:searchNearby").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 15000
            readTimeout = 20000
            doOutput = true
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("X-Goog-Api-Key", apiKey)
            setRequestProperty(
                "X-Goog-FieldMask",
                "places.id,places.displayName,places.location,places.rating,places.userRatingCount,places.photos",
            )
        }
        try {
            connection.outputStream.use { it.write(body.toString().toByteArray(StandardCharsets.UTF_8)) }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.let { input ->
                BufferedReader(InputStreamReader(input, StandardCharsets.UTF_8)).use { it.readText() }
            }.orEmpty()
            if (status == 429 || text.contains("RESOURCE_EXHAUSTED") || text.contains("quota", ignoreCase = true)) {
                quotaBlocked = true
                return emptyList()
            }
            if (status !in 200..299 || text.isBlank()) {
                return emptyList()
            }
            val places = JSONObject(text).optJSONArray("places") ?: return emptyList()
            val found = mutableListOf<NearbyPlace>()
            for (index in 0 until places.length()) {
                val place = places.optJSONObject(index) ?: continue
                val location = place.optJSONObject("location") ?: continue
                val photos = place.optJSONArray("photos")
                found.add(
                    NearbyPlace(
                        name = place.optJSONObject("displayName")?.optString("text").orEmpty(),
                        lat = location.optDouble("latitude"),
                        lng = location.optDouble("longitude"),
                        rating = place.optDouble("rating", Double.NaN),
                        reviewCount = place.optInt("userRatingCount"),
                        photoName = photos?.optJSONObject(0)?.optString("name").orEmpty(),
                    ),
                )
            }
            cache[key] = found
            return found
        } catch (_: Exception) {
            return emptyList()
        } finally {
            connection.disconnect()
        }
    }

    companion object {
        fun namesMatch(stayName: String, candidate: String): Boolean {
            val left = normalize(stayName)
            val right = normalize(candidate)
            if (left.length < 4 || right.length < 4 || stayName.startsWith("Unnamed", ignoreCase = true)) {
                return false
            }
            if (left == right) {
                return true
            }
            val shorter = if (left.length <= right.length) left else right
            val longer = if (left.length <= right.length) right else left
            val shorterTokens = shorter.split(" ").filter { it.length > 2 }
            if ((left.contains(right) || right.contains(left)) && shorterTokens.size >= 2 && shorter.length.toDouble() / longer.length >= 0.5) {
                return true
            }
            val leftTokens = distinctiveTokens(stayName)
            val rightTokens = distinctiveTokens(candidate).toSet()
            return leftTokens.size >= 2 && leftTokens.all { it in rightTokens }
        }

        fun namesClose(stayName: String, candidate: String): Boolean {
            if (namesMatch(stayName, candidate)) {
                return true
            }
            if (stayName.startsWith("Unnamed", ignoreCase = true)) {
                return false
            }
            val leftTokens = distinctiveTokens(stayName)
            val rightTokens = distinctiveTokens(candidate).toSet()
            return leftTokens.isNotEmpty() && leftTokens.all { it in rightTokens }
        }

        private fun distinctiveTokens(value: String): List<String> =
            normalize(value).split(" ").filter { it.length > 3 }

        private fun normalize(value: String): String {
            val folded = java.text.Normalizer.normalize(value, java.text.Normalizer.Form.NFD)
                .replace(Regex("\\p{M}+"), "")
                .lowercase()
            return folded
                .replace(Regex("\\b(hotel|hostel|camping|campsite|camp|the|and|le|la|les|de|du|des|et|au|aux)\\b"), " ")
                .replace(Regex("[^a-z0-9]+"), " ")
                .trim()
        }
    }
}
