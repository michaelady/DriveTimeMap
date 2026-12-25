package io.github.michaelady.drivetimemap

import android.app.DatePickerDialog
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.net.Uri
import android.os.Bundle
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.Spinner
import android.widget.TextView
import android.view.View
import androidx.appcompat.app.AppCompatActivity
import com.google.android.gms.maps.CameraUpdateFactory
import com.google.android.gms.maps.GoogleMap
import com.google.android.gms.maps.SupportMapFragment
import com.google.android.gms.maps.model.BitmapDescriptorFactory
import com.google.android.gms.maps.model.LatLng
import com.google.android.gms.maps.model.LatLngBounds
import com.google.android.gms.maps.model.Marker
import com.google.android.gms.maps.model.MarkerOptions
import com.google.android.gms.maps.model.PolygonOptions
import java.net.URL
import java.util.Calendar
import java.util.concurrent.Executors

class StaysActivity : AppCompatActivity() {
    private val executor = Executors.newSingleThreadExecutor()
    private val accommodationClient = AccommodationClient()
    private val photoClient = StayPhotoClient()
    private val placesClient = StayPlacesClient()
    private var filtersOpen = false
    private var googleMap: GoogleMap? = null
    private val markers = mutableListOf<Marker>()
    private var inside: List<Stay> = emptyList()
    private var shown: List<Stay> = emptyList()
    private var trip = AccommodationParser.defaultTrip()
    private var adults = 2
    private var children = 0
    private var rooms = 1
    private var peripheryOnly = false
    private var bookingArea = ""
    private var airbnbArea = ""
    private var googleArea = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_stays)
        findViewById<Button>(R.id.backToMap).setOnClickListener { finish() }
        findViewById<Button>(R.id.checkinButton).setOnClickListener { pickDate(true) }
        findViewById<Button>(R.id.checkoutButton).setOnClickListener { pickDate(false) }
        findViewById<Button>(R.id.adultsMinus).setOnClickListener { changeGuests("adults", -1) }
        findViewById<Button>(R.id.adultsPlus).setOnClickListener { changeGuests("adults", 1) }
        findViewById<Button>(R.id.childrenMinus).setOnClickListener { changeGuests("children", -1) }
        findViewById<Button>(R.id.childrenPlus).setOnClickListener { changeGuests("children", 1) }
        findViewById<Button>(R.id.roomsMinus).setOnClickListener { changeGuests("rooms", -1) }
        findViewById<Button>(R.id.roomsPlus).setOnClickListener { changeGuests("rooms", 1) }
        findViewById<Button>(R.id.areaFull).setOnClickListener {
            peripheryOnly = false
            applyFilters()
        }
        findViewById<Button>(R.id.areaPeriphery).setOnClickListener {
            peripheryOnly = true
            applyFilters()
        }
        findViewById<Button>(R.id.searchStaysButton).setOnClickListener { searchStays() }
        findViewById<Button>(R.id.toggleFilters).setOnClickListener { setFiltersOpen(!filtersOpen) }
        setFiltersOpen(false)
        findViewById<Button>(R.id.stayBookingArea).setOnClickListener { openUrl(bookingArea) }
        findViewById<Button>(R.id.stayAirbnbArea).setOnClickListener { openUrl(airbnbArea) }
        findViewById<Button>(R.id.stayGoogleArea).setOnClickListener { openUrl(googleArea) }
        findViewById<Spinner>(R.id.staySort).adapter = ArrayAdapter(
            this,
            android.R.layout.simple_spinner_dropdown_item,
            listOf("Distance from start", "Closest to the edge", "Stars", "Name"),
        )
        renderTrip()
        val summary = findViewById<TextView>(R.id.staySummary)
        val startLat = StaySearchStore.startLat
        val startLng = StaySearchStore.startLng
        if (startLat == null || startLng == null || StaySearchStore.polygons.isEmpty()) {
            summary.text = "Draw a reachable area on the map, then open accommodation search."
            return
        }
        summary.text = listOf(
            StaySearchStore.startLabel.ifBlank { "Chosen start" },
            StaySearchStore.mode,
            "${StaySearchStore.minutes} min",
        ).joinToString(" · ")

        if (BuildConfig.MAPS_API_KEY.isBlank()) {
            setStatus(getString(R.string.missing_key))
        } else {
            val mapFragment = supportFragmentManager.findFragmentById(R.id.stayMap) as SupportMapFragment
            mapFragment.getMapAsync { map ->
                googleMap = map
                map.uiSettings.isMapToolbarEnabled = false
                map.setOnMarkerClickListener { marker ->
                    val stay = shown.firstOrNull { it.id == marker.tag }
                    if (stay != null) {
                        showStay(stay)
                        true
                    } else {
                        false
                    }
                }
                drawArea()
            }
        }
        searchStays()
    }

    override fun onDestroy() {
        executor.shutdownNow()
        super.onDestroy()
    }

    private fun renderTrip() {
        findViewById<Button>(R.id.checkinButton).text = "Check-in ${trip.checkin}"
        findViewById<Button>(R.id.checkoutButton).text = "Check-out ${trip.checkout}"
        findViewById<TextView>(R.id.adultsValue).text = adults.toString()
        findViewById<TextView>(R.id.childrenValue).text = children.toString()
        findViewById<TextView>(R.id.roomsValue).text = rooms.toString()
        findViewById<EditText>(R.id.childAges).visibility = if (children > 0) android.view.View.VISIBLE else android.view.View.GONE
    }

    private fun currentTrip(): StayTrip {
        val ages = findViewById<EditText>(R.id.childAges).text.toString()
            .split(",")
            .mapNotNull { it.trim().toIntOrNull() }
            .map { it.coerceIn(0, 17) }
            .toMutableList()
        while (ages.size < children) {
            ages.add(8)
        }
        return trip.copy(adults = adults, children = children, rooms = rooms, childAges = ages.take(children))
    }

    private fun changeGuests(field: String, delta: Int) {
        when (field) {
            "adults" -> adults = (adults + delta).coerceIn(1, 16)
            "children" -> children = (children + delta).coerceIn(0, 10)
            else -> rooms = (rooms + delta).coerceIn(1, 8)
        }
        renderTrip()
        if (inside.isNotEmpty()) {
            applyFilters()
        }
    }

    private fun pickDate(checkin: Boolean) {
        val parts = (if (checkin) trip.checkin else trip.checkout).split("-").map { it.toInt() }
        DatePickerDialog(this, { _, year, month, day ->
            val value = "%04d-%02d-%02d".format(year, month + 1, day)
            trip = if (checkin) trip.copy(checkin = value) else trip.copy(checkout = value)
            renderTrip()
            if (inside.isNotEmpty()) {
                applyFilters()
            }
        }, parts[0], parts[1] - 1, parts[2]).show()
    }

    private fun selectedTypes(): List<String> {
        val types = mutableListOf<String>()
        if (findViewById<CheckBox>(R.id.stayHotel).isChecked) types.add("hotel")
        if (findViewById<CheckBox>(R.id.stayGuesthouse).isChecked) types.add("guesthouse")
        if (findViewById<CheckBox>(R.id.stayApartment).isChecked) types.add("apartment")
        if (findViewById<CheckBox>(R.id.stayHostel).isChecked) types.add("hostel")
        if (findViewById<CheckBox>(R.id.stayChalet).isChecked) types.add("chalet")
        return types
    }

    private fun selectedFacilities(): List<String> {
        val facilities = mutableListOf<String>()
        if (findViewById<CheckBox>(R.id.facilityWifi).isChecked) facilities.add("wifi")
        if (findViewById<CheckBox>(R.id.facilityParking).isChecked) facilities.add("parking")
        if (findViewById<CheckBox>(R.id.facilityPets).isChecked) facilities.add("pets")
        if (findViewById<CheckBox>(R.id.facilityPool).isChecked) facilities.add("pool")
        if (findViewById<CheckBox>(R.id.facilityRestaurant).isChecked) facilities.add("restaurant")
        if (findViewById<CheckBox>(R.id.facilityAc).isChecked) facilities.add("ac")
        if (findViewById<CheckBox>(R.id.facilityWheelchair).isChecked) facilities.add("wheelchair")
        return facilities
    }

    private fun searchStays() {
        val startLat = StaySearchStore.startLat ?: return
        val startLng = StaySearchStore.startLng ?: return
        val dateError = AccommodationParser.validateDates(trip.checkin, trip.checkout)
        if (dateError.isNotBlank()) {
            setStatus(dateError)
            return
        }
        setStatus("Searching for accommodation inside the reachable area…")
        val polygons = StaySearchStore.polygons
        val tripNow = currentTrip()
        executor.execute {
            try {
                val result = accommodationClient.search(
                    polygons,
                    startLat,
                    startLng,
                    listOf("hotel", "guesthouse", "apartment", "hostel", "chalet"),
                    "",
                    tripNow,
                )
                runOnUiThread {
                    inside = result.stays
                    bookingArea = result.bookingArea
                    airbnbArea = result.airbnbArea
                    googleArea = result.googleHotelsArea
                    applyFilters()
                    loadPhotos()
                }
            } catch (error: Exception) {
                runOnUiThread { setStatus(error.message ?: "Could not search for accommodation.") }
            }
        }
    }

    private fun setFiltersOpen(open: Boolean) {
        filtersOpen = open
        findViewById<View>(R.id.stayFilters).visibility = if (open) View.VISIBLE else View.GONE
        val count = activeFilterCount()
        findViewById<Button>(R.id.toggleFilters).text = if (open) {
            getString(R.string.hide_filters)
        } else if (count > 0) {
            "${getString(R.string.filters)} ($count)"
        } else {
            getString(R.string.filters)
        }
    }

    private fun activeFilterCount(): Int {
        var count = 0
        if (peripheryOnly) count += 1
        if (selectedTypes().size != 5) count += 1
        count += selectedFacilities().size
        if (findViewById<EditText>(R.id.stayKeyword).text.toString().isNotBlank()) count += 1
        if (findViewById<Spinner>(R.id.staySort).selectedItemPosition > 0) count += 1
        return count
    }

    private fun loadPhotos() {
        val pending = shown
        if (pending.isEmpty()) {
            return
        }
        val startLat = StaySearchStore.startLat ?: return
        val startLng = StaySearchStore.startLng ?: return
        executor.execute {
            val photos = photoClient.resolve(pending.filter { it.photoUrl.isBlank() })
            val places = placesClient.lookup(BuildConfig.MAPS_API_KEY, startLat, startLng, 25000, true)
            runOnUiThread {
                fun enrich(stay: Stay): Stay {
                    val photo = photos[stay.id]
                    val place = placesClient.match(stay, places)
                    return stay.copy(
                        photoUrl = photo?.url ?: stay.photoUrl,
                        photoSource = photo?.source ?: stay.photoSource,
                        googleRating = place?.rating ?: stay.googleRating,
                        googleReviewCount = place?.reviewCount ?: stay.googleReviewCount,
                    )
                }
                inside = inside.map(::enrich)
                shown = shown.map(::enrich)
                renderCards()
            }
        }
    }

    private fun applyFilters() {
        val types = AccommodationParser.tourismValues(selectedTypes()).toSet()
        val facilities = selectedFacilities()
        val keyword = findViewById<EditText>(R.id.stayKeyword).text.toString().trim().lowercase()
        val tripNow = currentTrip()
        val dateError = AccommodationParser.validateDates(tripNow.checkin, tripNow.checkout)
        if (dateError.isNotBlank()) {
            setStatus(dateError)
            return
        }
        var matched = inside.filter { stay ->
            (stay.tourism.isBlank() || stay.tourism in types) &&
                (!peripheryOnly || stay.periphery) &&
                facilities.all { it in stay.facilities } &&
                (keyword.isBlank() || "${stay.name} ${stay.typeLabel} ${stay.address} ${stay.area}".lowercase().contains(keyword))
        }.map { it.copy(links = AccommodationParser.linksFor(it, tripNow)) }
        matched = when (findViewById<Spinner>(R.id.staySort).selectedItemPosition) {
            1 -> matched.sortedBy { it.edgeKm }
            2 -> matched.sortedWith(compareByDescending<Stay> { it.stars.toDoubleOrNull() ?: -1.0 }.thenBy { it.name })
            3 -> matched.sortedBy { it.name }
            else -> matched.sortedBy { it.distanceKm }
        }
        shown = matched.take(40)
        drawArea()
        renderCards()
        loadPhotos()
        val modeText = if (peripheryOnly) "on the periphery" else "inside the reachable area"
        setStatus(
            if (matched.isEmpty()) {
                "No OpenStreetMap accommodations match these filters $modeText."
            } else {
                "${matched.size} accommodation${if (matched.size == 1) "" else "s"} $modeText. Showing ${shown.size}. Pins are from OpenStreetMap. Live prices open on the accommodation sites."
            },
        )
    }

    private fun drawArea() {
        val map = googleMap ?: return
        val startLat = StaySearchStore.startLat ?: return
        val startLng = StaySearchStore.startLng ?: return
        map.clear()
        markers.clear()
        val bounds = LatLngBounds.builder().include(LatLng(startLat, startLng))
        map.addMarker(MarkerOptions().position(LatLng(startLat, startLng)).title("Start"))
        for (shape in StaySearchStore.polygons) {
            val outer = shape.outer.map { LatLng(it.lat, it.lng) }
            map.addPolygon(
                PolygonOptions()
                    .addAll(outer)
                    .strokeColor(0xFF0F766E.toInt())
                    .fillColor(if (peripheryOnly) 0x140F766E else 0x380F766E)
                    .strokeWidth(4f),
            )
            outer.forEach { bounds.include(it) }
            if (peripheryOnly) {
                val inset = AccommodationParser.insetRing(shape.outer, startLat, startLng).map { LatLng(it.lat, it.lng) }
                if (inset.size >= 3) {
                    map.addPolygon(
                        PolygonOptions()
                            .addAll(outer)
                            .addHole(inset)
                            .strokeColor(0xFFC9840A.toInt())
                            .fillColor(0x47C9840A)
                            .strokeWidth(2f),
                    )
                }
            }
        }
        for (stay in shown) {
            val marker = map.addMarker(
                MarkerOptions()
                    .position(LatLng(stay.lat, stay.lng))
                    .title(stay.name)
                    .icon(BitmapDescriptorFactory.defaultMarker(BitmapDescriptorFactory.HUE_ORANGE)),
            )
            marker?.tag = stay.id
            if (marker != null) {
                markers.add(marker)
            }
        }
        map.moveCamera(CameraUpdateFactory.newLatLngBounds(bounds.build(), 48))
    }

    private fun renderCards() {
        val list = findViewById<LinearLayout>(R.id.stayCards)
        list.removeAllViews()
        for (stay in shown) {
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(0, 0, 0, 24)
            }
            val photo = ImageView(this).apply {
                layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 280)
                scaleType = ImageView.ScaleType.CENTER_CROP
                setBackgroundColor(0xFF1B3530.toInt())
                contentDescription = if (stay.photoUrl.isBlank()) "Map preview, no photo" else "${stay.name} photo"
            }
            executor.execute {
                val bitmap = if (stay.photoUrl.isNotBlank()) {
                    downloadBitmap(stay.photoUrl)
                } else {
                    mapThumbnail(stay)
                }
                if (bitmap != null) {
                    runOnUiThread { photo.setImageBitmap(bitmap) }
                }
            }
            val preview = TextView(this).apply {
                text = if (stay.photoUrl.isBlank()) {
                    "Map thumbnail · no photo found · © OpenStreetMap"
                } else {
                    "Photo: ${stay.photoSource}"
                }
                setTextColor(0xFFF4EFE4.toInt())
            }
            val details = TextView(this).apply {
                val facilities = stay.facilities.mapNotNull { AccommodationParser.facilityLabels[it] }.joinToString(", ")
                val rating = if (stay.googleRating.isFinite()) {
                    "Google rating ${"%.1f".format(java.util.Locale.US, stay.googleRating)}" +
                        if (stay.googleReviewCount > 0) " · ${stay.googleReviewCount} Google reviews" else ""
                } else {
                    ""
                }
                text = listOf(
                    stay.name,
                    listOf(stay.typeLabel, stay.stars.takeIf { it.isNotBlank() }?.let { "$it stars" }, stay.address.ifBlank { stay.area }).filterNotNull().filter { it.isNotBlank() }.joinToString(" · "),
                    listOf(stay.fromStart, stay.toEdge).filter { it.isNotBlank() }.joinToString(" · "),
                    rating,
                    facilities,
                    stay.phone,
                    stay.description,
                    "Guest ratings, live prices, and booking are on the accommodation sites.",
                ).filter { it.isNotBlank() }.joinToString("\n")
                setTextColor(0xFFF4EFE4.toInt())
                setOnClickListener {
                    googleMap?.animateCamera(CameraUpdateFactory.newLatLng(LatLng(stay.lat, stay.lng)))
                    showStay(stay)
                }
            }
            val links = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            fun linkButton(label: String, url: String) {
                if (url.isBlank()) return
                links.addView(Button(this).apply {
                    text = label
                    setOnClickListener { openUrl(url) }
                })
            }
            linkButton("Booking", stay.links.booking)
            linkButton("Airbnb", stay.links.airbnb)
            linkButton("Hotels", stay.links.googleHotels)
            card.addView(photo)
            card.addView(preview)
            card.addView(details)
            card.addView(links)
            list.addView(card)
        }
    }

    private fun downloadBitmap(url: String): Bitmap? {
        return runCatching {
            val connection = (URL(url).openConnection() as java.net.HttpURLConnection).apply {
                connectTimeout = 15000
                readTimeout = 20000
                setRequestProperty("User-Agent", "DriveTimeMap/1.0 (https://michaelady.github.io/DriveTimeMap/)")
            }
            try {
                connection.inputStream.use { BitmapFactory.decodeStream(it) }
            } finally {
                connection.disconnect()
            }
        }.getOrNull()
    }

    private fun mapThumbnail(stay: Stay): Bitmap? {
        val tile = downloadBitmap(photoClient.mapTileUrl(stay.lat, stay.lng)) ?: return null
        val bitmap = tile.copy(Bitmap.Config.ARGB_8888, true)
        val pin = photoClient.mapPinFraction(stay.lat, stay.lng)
        val canvas = Canvas(bitmap)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFC9840A.toInt() }
        canvas.drawCircle(pin.first * bitmap.width, pin.second * bitmap.height, 8f, paint)
        return bitmap
    }

    private fun showStay(stay: Stay) {
        androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle(stay.name)
            .setMessage(
                listOf(stay.typeLabel, stay.address.ifBlank { stay.area }, stay.fromStart, stay.toEdge, "Source: OpenStreetMap")
                    .filter { it.isNotBlank() }
                    .joinToString("\n"),
            )
            .setPositiveButton("Booking.com") { _, _ -> openUrl(stay.links.booking) }
            .setNegativeButton("Google Hotels") { _, _ -> openUrl(stay.links.googleHotels) }
            .setNeutralButton("Airbnb") { _, _ -> openUrl(stay.links.airbnb) }
            .show()
    }

    private fun setStatus(message: String) {
        findViewById<TextView>(R.id.stayStatus).text = message
    }

    private fun openUrl(url: String) {
        if (url.isBlank()) return
        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
    }
}
