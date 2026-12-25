package io.github.michaelady.drivetimemap

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AccommodationParserTest {
    private val square = PerimeterPolygon(
        outer = listOf(
            LatLngPoint(44.4, 26.0),
            LatLngPoint(44.4, 26.2),
            LatLngPoint(44.5, 26.2),
            LatLngPoint(44.5, 26.0),
            LatLngPoint(44.4, 26.0),
        ),
        holes = listOf(
            listOf(
                LatLngPoint(44.44, 26.09),
                LatLngPoint(44.44, 26.11),
                LatLngPoint(44.46, 26.11),
                LatLngPoint(44.46, 26.09),
                LatLngPoint(44.44, 26.09),
            ),
        ),
    )

    @Test
    fun pointInPolygonRejectsHoleAndOutsidePoint() {
        assertTrue(AccommodationParser.pointInPolygons(44.42, 26.05, listOf(square)))
        assertFalse(AccommodationParser.pointInPolygons(44.45, 26.10, listOf(square)))
        assertFalse(AccommodationParser.pointInPolygons(44.42, 26.30, listOf(square)))
    }

    @Test
    fun overpassStayKeepsNameAndBuildsSiteLinksWithoutAPrice() {
        val payload = JSONObject(
            """
            {
              "elements": [
                {
                  "type": "node",
                  "id": 1,
                  "lat": 44.42,
                  "lon": 26.05,
                  "tags": {
                    "name": "River Hotel",
                    "tourism": "hotel",
                    "website": "river.example",
                    "addr:city": "Bucharest"
                  }
                }
              ]
            }
            """.trimIndent(),
        )
        val stay = AccommodationParser.staysFromOverpass(payload).single()
        assertEquals("River Hotel", stay.name)
        assertEquals("https://river.example", stay.website)
        val links = AccommodationParser.linksFor(stay)
        assertTrue(links.booking.startsWith("https://www.booking.com/searchresults.html?ss="))
        assertTrue(links.airbnb.startsWith("https://www.airbnb.com/s/homes?query="))
        assertTrue(links.googleMaps.contains("google.com/maps/search"))
        assertTrue(links.googleHotels.contains("travel/hotels"))
        assertTrue(links.booking.contains("checkin="))
        assertFalse(links.booking.contains("price"))
    }

    @Test
    fun peripheryKeepsTheOuterBandAndFacilityTagsAreRead() {
        val startLat = 44.45
        val startLng = 26.10
        assertFalse(AccommodationParser.isOnPeriphery(44.45, 26.10, startLat, startLng, listOf(square)))
        assertTrue(AccommodationParser.isOnPeriphery(44.492, 26.10, startLat, startLng, listOf(square)))
        val tags = JSONObject("""{"internet_access":"wlan","parking":"yes","wheelchair":"limited"}""")
        assertEquals(listOf("wifi", "parking", "wheelchair"), AccommodationParser.facilitiesFromTags(tags))
        assertEquals("Check-out must be after check-in.", AccommodationParser.validateDates("2026-12-28", "2026-12-26"))
        assertTrue(StayPlacesClient.namesMatch("Hôtel DuPeyrou", "Hôtel DuPeyrou"))
        assertFalse(StayPlacesClient.namesMatch("La Nouvelle Plage", "Estavayer-le-Lac"))
        assertFalse(StayPlacesClient.namesMatch("Neuchâtel City Hotel", "Château de Neuchâtel"))
        assertTrue(StayPlacesClient.namesClose("Beaulac", "Hôtel Beaulac"))
        assertFalse(StayPlacesClient.namesMatch("Hotel Casa Capșa", "Odeon Theatre"))
        assertTrue(StayPhotoClient().mapTileUrl(46.8557, 6.8469).startsWith("https://tile.openstreetmap.org/15/"))
    }
}
