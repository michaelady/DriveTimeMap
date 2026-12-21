package io.github.michaelady.drivetimemap

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class IsochroneParserTest {
    @Test
    fun normalizeMinutesAcceptsDefaultAndRejectsOutOfRange() {
        assertEquals(15, IsochroneParser.normalizeMinutes("15"))
        assertEquals(120, IsochroneParser.combineHoursAndMinutes("2", "0"))
        assertEquals(600, IsochroneParser.normalizeMinutes("600"))
        try {
            IsochroneParser.normalizeMinutes("601")
            throw AssertionError("Expected out-of-range minutes to fail")
        } catch (error: IsochroneException) {
            assertTrue(error.message!!.contains("10 hours"))
        }
    }

    @Test
    fun polygonsFromGeoJsonReadsOuterRingAndHole() {
        val payload = JSONObject(
            """
            {
              "type": "FeatureCollection",
              "features": [
                {
                  "type": "Feature",
                  "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                      [[26.1, 44.4], [26.2, 44.4], [26.2, 44.5], [26.1, 44.4]],
                      [[26.14, 44.43], [26.15, 44.43], [26.15, 44.44], [26.14, 44.43]]
                    ]
                  }
                }
              ]
            }
            """.trimIndent(),
        )
        val polygons = IsochroneParser.polygonsFromGeoJson(payload)
        assertEquals(1, polygons.size)
        assertEquals(44.4, polygons[0].outer[0].lat, 0.0001)
        assertEquals(26.1, polygons[0].outer[0].lng, 0.0001)
        assertEquals(1, polygons[0].holes.size)
    }
}
