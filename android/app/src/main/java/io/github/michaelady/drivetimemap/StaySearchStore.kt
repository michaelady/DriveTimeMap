package io.github.michaelady.drivetimemap

object StaySearchStore {
    var startLat: Double? = null
    var startLng: Double? = null
    var startLabel: String = ""
    var mode: String = "drive"
    var minutes: Int = 15
    var polygons: List<PerimeterPolygon> = emptyList()
}
