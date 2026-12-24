package io.github.michaelady.drivetimemap

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Geocoder
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.CheckBox
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.appcompat.app.AlertDialog
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.SeekBar
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.maps.CameraUpdateFactory
import com.google.android.gms.maps.GoogleMap
import com.google.android.gms.maps.SupportMapFragment
import com.google.android.gms.maps.model.BitmapDescriptorFactory
import com.google.android.gms.maps.model.LatLng
import com.google.android.gms.maps.model.LatLngBounds
import com.google.android.gms.maps.model.Marker
import com.google.android.gms.maps.model.MarkerOptions
import com.google.android.gms.maps.model.Polygon
import com.google.android.gms.maps.model.PolygonOptions
import java.util.Locale
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {
    private companion object {
        const val FALLBACK_LAT = 20.0
        const val FALLBACK_LNG = 0.0
        const val FALLBACK_ZOOM = 2f
        const val LOCATION_ZOOM = 12f
    }

    private val executor = Executors.newSingleThreadExecutor()
    private val isochroneClient = IsochroneClient()
    private val accommodationClient = AccommodationClient()
    private val drawnPolygons = mutableListOf<Polygon>()
    private val stayMarkers = mutableListOf<Marker>()
    private var perimeterPolygons: List<PerimeterPolygon> = emptyList()
    private var stays: List<Stay> = emptyList()
    private var staySearchSerial = 0
    private var areaBookingUrl = ""
    private var areaAirbnbUrl = ""
    private var areaGoogleUrl = ""

    private var googleMap: GoogleMap? = null
    private var marker: Marker? = null
    private var start: LatLng? = null
    private var startLabel: String = ""
    private var requestSerial = 0

    private lateinit var searchField: EditText
    private lateinit var hoursField: EditText
    private lateinit var minutesField: EditText
    private lateinit var minutesSeek: SeekBar
    private lateinit var statusView: TextView
    private lateinit var computeButton: Button
    private lateinit var mapFallback: TextView
    private lateinit var settingsBody: View
    private lateinit var toggleSettings: Button
    private var settingsCollapsed = false
    private var pendingLocationCompute = false
    private var travelMode = "drive"
    private lateinit var modeDrive: Button
    private lateinit var modeTransit: Button
    private lateinit var modeBike: Button

    private val locationPermission = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { grants ->
        val granted = grants[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
            grants[Manifest.permission.ACCESS_COARSE_LOCATION] == true
        if (granted) {
            readDeviceLocation(
                computeAfter = pendingLocationCompute,
                onlyIfNoStart = !pendingLocationCompute,
            )
        } else if (pendingLocationCompute && start != null) {
            setStatus("Location permission was denied or the device location is unavailable.")
        } else {
            showLocationFallback()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        searchField = findViewById(R.id.search)
        hoursField = findViewById(R.id.hours)
        minutesField = findViewById(R.id.minutes)
        minutesSeek = findViewById(R.id.minutesSeek)
        statusView = findViewById(R.id.status)
        computeButton = findViewById(R.id.computeButton)
        mapFallback = findViewById(R.id.mapFallback)
        settingsBody = findViewById(R.id.settingsBody)
        toggleSettings = findViewById(R.id.toggleSettings)
        modeDrive = findViewById(R.id.modeDrive)
        modeTransit = findViewById(R.id.modeTransit)
        modeBike = findViewById(R.id.modeBike)

        bindControls()
        setTravelMode("drive")
        val prefs = getSharedPreferences("drivetimemap", MODE_PRIVATE)
        if (!prefs.getBoolean("introDismissed", false)) {
            showIntro(stepWalkthrough = false)
        }
        if (savedInstanceState?.getBoolean("settingsCollapsed") == true) {
            setSettingsCollapsed(true)
        }

        if (BuildConfig.MAPS_API_KEY.isBlank()) {
            mapFallback.visibility = android.view.View.VISIBLE
            setStatus(getString(R.string.missing_key))
            return
        }

        val mapFragment = supportFragmentManager.findFragmentById(R.id.map) as SupportMapFragment
        mapFragment.getMapAsync { map ->
            googleMap = map
            map.uiSettings.isMapToolbarEnabled = false
            map.moveCamera(CameraUpdateFactory.newLatLngZoom(LatLng(FALLBACK_LAT, FALLBACK_LNG), FALLBACK_ZOOM))
            map.setOnMapClickListener { point ->
                setStart(point, "")
                computePerimeter()
            }
            map.setOnMarkerClickListener { clicked ->
                val stayId = clicked.tag as? String
                val stay = stays.firstOrNull { it.id == stayId }
                if (stay != null) {
                    showStayDetails(stay)
                    true
                } else {
                    false
                }
            }
            setStatus(getString(R.string.finding_location))
            requestLocation(computeAfter = false)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean("settingsCollapsed", settingsCollapsed)
    }

    override fun onDestroy() {
        executor.shutdownNow()
        super.onDestroy()
    }

    private fun bindControls() {
        findViewById<Button>(R.id.searchButton).setOnClickListener { searchPlace() }
        findViewById<Button>(R.id.locateButton).setOnClickListener { requestLocation(computeAfter = true) }
        findViewById<Button>(R.id.clearButton).setOnClickListener { clearStart() }
        computeButton.setOnClickListener { computePerimeter() }
        findViewById<Button>(R.id.findStaysButton).setOnClickListener { findStays() }
        findViewById<Button>(R.id.stayBookingArea).setOnClickListener { openUrl(areaBookingUrl) }
        findViewById<Button>(R.id.stayAirbnbArea).setOnClickListener { openUrl(areaAirbnbUrl) }
        findViewById<Button>(R.id.stayGoogleArea).setOnClickListener { openUrl(areaGoogleUrl) }
        toggleSettings.setOnClickListener { setSettingsCollapsed(!settingsCollapsed) }
        findViewById<Button>(R.id.helpButton).setOnClickListener { showIntro(stepWalkthrough = false) }
        modeDrive.setOnClickListener { setTravelMode("drive") }
        modeTransit.setOnClickListener { setTravelMode("transit") }
        modeBike.setOnClickListener { setTravelMode("bike") }

        searchField.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_SEARCH) {
                searchPlace()
                true
            } else {
                false
            }
        }

        minutesSeek.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                if (fromUser) {
                    showDriveTime(progress * 5 + DriveTimeLimits.MIN_MINUTES)
                }
            }

            override fun onStartTrackingTouch(seekBar: SeekBar?) = Unit
            override fun onStopTrackingTouch(seekBar: SeekBar?) = Unit
        })
    }

    private fun searchPlace() {
        val query = searchField.text.toString().trim()
        if (query.isEmpty()) {
            setStatus("Enter a place or address to search.")
            return
        }
        if (googleMap == null) {
            setStatus(getString(R.string.missing_key))
            return
        }
        setStatus("Searching for that place…")
        executor.execute {
            try {
                val geocoder = Geocoder(this, Locale.getDefault())
                @Suppress("DEPRECATION")
                val matches = geocoder.getFromLocationName(query, 1)
                val match = matches?.firstOrNull()
                runOnUiThread {
                    if (match == null) {
                        setStatus("No place matched that search.")
                    } else {
                        val label = match.getAddressLine(0) ?: query
                        setStart(LatLng(match.latitude, match.longitude), label)
                        computePerimeter()
                    }
                }
            } catch (_: Exception) {
                runOnUiThread { setStatus("Place search failed. Check the network connection.") }
            }
        }
    }

    private fun requestLocation(computeAfter: Boolean) {
        pendingLocationCompute = computeAfter
        val fine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
        val coarse = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION)
        if (fine == PackageManager.PERMISSION_GRANTED || coarse == PackageManager.PERMISSION_GRANTED) {
            readDeviceLocation(computeAfter = computeAfter, onlyIfNoStart = !computeAfter)
        } else {
            locationPermission.launch(
                arrayOf(
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION,
                ),
            )
        }
    }

    private fun readDeviceLocation(computeAfter: Boolean, onlyIfNoStart: Boolean) {
        setStatus(if (computeAfter) "Reading the device location…" else getString(R.string.finding_location))
        val client = LocationServices.getFusedLocationProviderClient(this)
        try {
            client.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, null)
                .addOnSuccessListener { location ->
                    if (location == null) {
                        if (onlyIfNoStart && start == null) {
                            showLocationFallback()
                        } else {
                            setStatus("The device location is unavailable right now.")
                        }
                    } else if (!onlyIfNoStart || start == null) {
                        val point = LatLng(location.latitude, location.longitude)
                        setStart(point, "Current location", LOCATION_ZOOM)
                        if (computeAfter) {
                            computePerimeter()
                        } else {
                            setStatus(getString(R.string.started_at_location))
                        }
                    }
                }
                .addOnFailureListener {
                    if (onlyIfNoStart && start == null) {
                        showLocationFallback()
                    } else {
                        setStatus("The device location is unavailable right now.")
                    }
                }
        } catch (_: SecurityException) {
            if (start == null) {
                showLocationFallback()
            } else {
                setStatus("Location permission was denied or the device location is unavailable.")
            }
        }
    }

    private fun showLocationFallback() {
        if (start != null) {
            setStatus(getString(R.string.location_fallback))
            return
        }
        googleMap?.moveCamera(CameraUpdateFactory.newLatLngZoom(LatLng(FALLBACK_LAT, FALLBACK_LNG), FALLBACK_ZOOM))
        setStatus(getString(R.string.location_fallback))
    }

    private fun computePerimeter() {
        val map = googleMap
        val origin = start
        if (map == null) {
            setStatus(getString(R.string.missing_key))
            return
        }
        if (origin == null) {
            setStatus(getString(R.string.empty_status))
            return
        }
        val minutes = try {
            IsochroneParser.combineHoursAndMinutes(hoursField.text.toString(), minutesField.text.toString())
        } catch (error: IsochroneException) {
            setStatus(error.message ?: "Enter a driving time in hours and minutes.")
            return
        }
        showDriveTime(minutes)

        val serial = ++requestSerial
        computeButton.isEnabled = false
        val timeLabel = IsochroneParser.formatDriveTime(minutes)
        setStatus(
            when {
                travelMode == "transit" && minutes > DriveTimeLimits.TRANSIT_MAX_MINUTES -> {
                    "Public transport areas longer than 60 minutes cannot be computed with the free public transit service…"
                }
                minutes > DriveTimeLimits.ISOCHRONE_MAX_MINUTES && travelMode == "bike" -> {
                    "Sampling bike times for $timeLabel. Public isochrone services stop at 60 minutes…"
                }
                minutes > DriveTimeLimits.ISOCHRONE_MAX_MINUTES -> {
                    "Sampling road drive times for $timeLabel. Public isochrone services stop at 60 minutes…"
                }
                else -> "Finding everywhere reachable by ${modeLabel()} within $timeLabel…"
            },
        )
        executor.execute {
            try {
                val result = isochroneClient.fetch(origin.latitude, origin.longitude, minutes, travelMode)
                runOnUiThread {
                    if (serial != requestSerial) {
                        return@runOnUiThread
                    }
                    drawPerimeter(map, origin, result)
                    perimeterPolygons = result.polygons
                    val from = if (startLabel.isBlank()) "" else " from $startLabel"
                    val prefix = when {
                        result.note.isNotBlank() -> "${result.note} "
                        minutes > DriveTimeLimits.ISOCHRONE_MAX_MINUTES && travelMode != "transit" -> {
                            "Times over 60 minutes use sampled route times. "
                        }
                        else -> ""
                    }
                    setStatus("${prefix}Highlighted area is reachable by ${modeLabel()} within ${IsochroneParser.formatDriveTime(minutes)}$from.")
                    computeButton.isEnabled = true
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (serial != requestSerial) {
                        return@runOnUiThread
                    }
                    clearPolygons()
                    perimeterPolygons = emptyList()
                    setStatus(error.message ?: "Could not compute the drive-time area.")
                    computeButton.isEnabled = true
                }
            }
        }
    }

    private fun drawPerimeter(map: GoogleMap, origin: LatLng, result: PerimeterResult) {
        clearPolygons()
        val bounds = LatLngBounds.builder().include(origin)
        for (shape in result.polygons) {
            val options = PolygonOptions()
                .addAll(shape.outer.map { LatLng(it.lat, it.lng) })
                .strokeColor(0xFF0F766E.toInt())
                .strokeWidth(4f)
                .fillColor(0x470F766E)
            for (hole in shape.holes) {
                options.addHole(hole.map { LatLng(it.lat, it.lng) })
            }
            drawnPolygons.add(map.addPolygon(options))
            shape.outer.forEach { bounds.include(LatLng(it.lat, it.lng)) }
        }
        map.animateCamera(CameraUpdateFactory.newLatLngBounds(bounds.build(), 80))
    }

    private fun setStart(point: LatLng, label: String, zoom: Float? = null) {
        start = point
        startLabel = label
        if (label.isNotBlank()) {
            searchField.setText(label)
        }
        val map = googleMap ?: return
        marker?.remove()
        marker = map.addMarker(MarkerOptions().position(point).title("Starting point"))
        if (zoom != null) {
            map.animateCamera(CameraUpdateFactory.newLatLngZoom(point, zoom))
        } else {
            map.animateCamera(CameraUpdateFactory.newLatLng(point))
        }
    }

    private fun clearStart() {
        start = null
        startLabel = ""
        marker?.remove()
        marker = null
        clearPolygons()
        setStatus(getString(R.string.empty_status))
    }

    private fun clearPolygons() {
        drawnPolygons.forEach { it.remove() }
        drawnPolygons.clear()
        perimeterPolygons = emptyList()
        clearStays()
    }

    private fun clearStays() {
        staySearchSerial += 1
        stayMarkers.forEach { it.remove() }
        stayMarkers.clear()
        stays = emptyList()
        findViewById<LinearLayout>(R.id.stayList).removeAllViews()
        findViewById<View>(R.id.stayListScroll).visibility = View.GONE
        findViewById<View>(R.id.stayAreaLinks).visibility = View.GONE
        findViewById<View>(R.id.stayGoogleArea).visibility = View.GONE
    }

    private fun selectedStayTypes(): List<String> {
        val types = mutableListOf<String>()
        if (findViewById<CheckBox>(R.id.stayHotel).isChecked) types.add("hotel")
        if (findViewById<CheckBox>(R.id.stayGuesthouse).isChecked) types.add("guesthouse")
        if (findViewById<CheckBox>(R.id.stayApartment).isChecked) types.add("apartment")
        if (findViewById<CheckBox>(R.id.stayHostel).isChecked) types.add("hostel")
        if (findViewById<CheckBox>(R.id.stayChalet).isChecked) types.add("chalet")
        return types
    }

    private fun findStays() {
        val map = googleMap
        val origin = start
        if (map == null) {
            setStatus(getString(R.string.missing_key))
            return
        }
        if (perimeterPolygons.isEmpty() || origin == null) {
            setStatus("Draw a reachable area before searching for accommodation.")
            return
        }
        val typeIds = selectedStayTypes()
        if (typeIds.isEmpty()) {
            setStatus("Choose at least one accommodation type.")
            return
        }
        val keyword = findViewById<EditText>(R.id.stayKeyword).text.toString()
        val serial = ++staySearchSerial
        val button = findViewById<Button>(R.id.findStaysButton)
        button.isEnabled = false
        setStatus("Searching for accommodation inside the reachable area…")
        val polygons = perimeterPolygons
        executor.execute {
            try {
                val result = accommodationClient.search(polygons, origin.latitude, origin.longitude, typeIds, keyword)
                runOnUiThread {
                    if (serial != staySearchSerial) {
                        return@runOnUiThread
                    }
                    showStays(map, result)
                    button.isEnabled = true
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (serial != staySearchSerial) {
                        return@runOnUiThread
                    }
                    clearStays()
                    setStatus(error.message ?: "Could not search for accommodation.")
                    button.isEnabled = true
                }
            }
        }
    }

    private fun showStays(map: GoogleMap, result: StaySearchResult) {
        stayMarkers.forEach { it.remove() }
        stayMarkers.clear()
        stays = result.stays
        val list = findViewById<LinearLayout>(R.id.stayList)
        list.removeAllViews()
        areaBookingUrl = result.bookingArea
        areaAirbnbUrl = result.airbnbArea
        areaGoogleUrl = result.googleHotelsArea
        findViewById<View>(R.id.stayAreaLinks).visibility = View.VISIBLE
        findViewById<View>(R.id.stayGoogleArea).visibility = View.VISIBLE
        if (result.stays.isEmpty()) {
            findViewById<View>(R.id.stayListScroll).visibility = View.GONE
            setStatus("No OpenStreetMap accommodations of the chosen types are inside this reachable area.")
            return
        }
        for (stay in result.stays) {
            val stayMarker = map.addMarker(
                MarkerOptions()
                    .position(LatLng(stay.lat, stay.lng))
                    .title(stay.name)
                    .icon(BitmapDescriptorFactory.defaultMarker(BitmapDescriptorFactory.HUE_ORANGE)),
            )
            stayMarker?.tag = stay.id
            if (stayMarker != null) {
                stayMarkers.add(stayMarker)
            }
            val row = Button(this).apply {
                text = listOf(stay.name, stay.typeLabel, stay.fromStart).filter { it.isNotBlank() }.joinToString(" · ")
                setOnClickListener {
                    googleMap?.animateCamera(CameraUpdateFactory.newLatLng(LatLng(stay.lat, stay.lng)))
                    showStayDetails(stay)
                }
            }
            list.addView(row)
        }
        findViewById<View>(R.id.stayListScroll).visibility = View.VISIBLE
        val extra = if (result.totalInside > result.stays.size) " Showing the nearest ${result.stays.size}." else ""
        setStatus(
            "${result.totalInside} accommodation${if (result.totalInside == 1) "" else "s"} inside the reachable area.$extra Pins are from OpenStreetMap. Live prices open on the accommodation sites.",
        )
    }

    private fun showStayDetails(stay: Stay) {
        val bits = mutableListOf(stay.typeLabel)
        if (stay.stars.isNotBlank()) bits.add("${stay.stars} stars")
        if (stay.address.isNotBlank()) bits.add(stay.address) else if (stay.area.isNotBlank()) bits.add(stay.area)
        if (stay.fromStart.isNotBlank()) bits.add(stay.fromStart)
        bits.add("Source: OpenStreetMap")
        bits.add("Guest ratings, live prices, and booking are on the accommodation sites.")
        val builder = AlertDialog.Builder(this)
            .setTitle(stay.name)
            .setMessage(bits.joinToString("\n"))
            .setPositiveButton("Google Maps") { _, _ -> openUrl(stay.links.googleMaps) }
            .setNegativeButton("Booking.com") { _, _ -> openUrl(stay.links.booking) }
            .setNeutralButton("More links") { _, _ -> showStayLinks(stay) }
        builder.show()
    }

    private fun showStayLinks(stay: Stay) {
        val labels = mutableListOf("Airbnb", "Google Maps hotels")
        val urls = mutableListOf(stay.links.airbnb, stay.links.googleHotels)
        if (stay.links.website.isNotBlank()) {
            labels.add("Property website")
            urls.add(stay.links.website)
        }
        AlertDialog.Builder(this)
            .setTitle(stay.name)
            .setItems(labels.toTypedArray()) { _, index -> openUrl(urls[index]) }
            .show()
    }

    private fun openUrl(url: String) {
        if (url.isBlank()) {
            return
        }
        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
    }

    private fun showDriveTime(totalMinutes: Int) {
        hoursField.setText((totalMinutes / 60).toString())
        minutesField.setText((totalMinutes % 60).toString())
        minutesSeek.progress = ((totalMinutes - DriveTimeLimits.MIN_MINUTES) / 5).coerceIn(0, minutesSeek.max)
    }

    private fun setSettingsCollapsed(collapsed: Boolean) {
        settingsCollapsed = collapsed
        settingsBody.visibility = if (collapsed) View.GONE else View.VISIBLE
        toggleSettings.setText(if (collapsed) R.string.show_settings else R.string.hide_settings)
        findViewById<View>(R.id.panel).requestLayout()
        supportFragmentManager.findFragmentById(R.id.map)?.view?.requestLayout()
    }

    private fun setTravelMode(mode: String) {
        travelMode = mode
        modeDrive.alpha = if (mode == "drive") 1f else 0.65f
        modeTransit.alpha = if (mode == "transit") 1f else 0.65f
        modeBike.alpha = if (mode == "bike") 1f else 0.65f
        requestSerial += 1
        computeButton.isEnabled = true
        clearPolygons()
    }

    private fun modeLabel(): String {
        return when (travelMode) {
            "bike" -> "bike"
            "transit" -> "public transport"
            else -> "car"
        }
    }

    private fun showIntro(stepWalkthrough: Boolean) {
        val content = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            setPadding(48, 24, 48, 8)
        }
        val message = TextView(this).apply {
            text = if (stepWalkthrough) getString(R.string.intro_walk) else getString(R.string.intro_about)
        }
        content.addView(message)
        if (!stepWalkthrough) {
            val imageId = resources.getIdentifier("example_perimeter", "drawable", packageName)
            if (imageId != 0) {
                content.addView(
                    ImageView(this).apply {
                        setImageResource(imageId)
                        adjustViewBounds = true
                        contentDescription = getString(R.string.intro_example)
                    },
                )
            }
        }
        val scroll = android.widget.ScrollView(this).apply {
            addView(content)
        }
        val builder = AlertDialog.Builder(this)
            .setTitle(if (stepWalkthrough) R.string.intro_walk_title else R.string.intro_title)
            .setView(scroll)
            .setCancelable(true)
            .setNegativeButton(R.string.intro_skip) { _, _ -> rememberIntroDismissed() }
        if (stepWalkthrough) {
            builder.setNeutralButton(R.string.intro_back) { _, _ -> showIntro(stepWalkthrough = false) }
            builder.setPositiveButton(R.string.intro_done) { _, _ -> rememberIntroDismissed() }
        } else {
            builder.setPositiveButton(R.string.intro_next) { _, _ -> showIntro(stepWalkthrough = true) }
        }
        builder.setOnCancelListener { rememberIntroDismissed() }
        builder.show()
    }

    private fun rememberIntroDismissed() {
        getSharedPreferences("drivetimemap", MODE_PRIVATE).edit().putBoolean("introDismissed", true).apply()
    }

    private fun setStatus(message: String) {
        statusView.text = message
    }
}
