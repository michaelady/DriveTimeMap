package io.github.michaelady.drivetimemap

import android.Manifest
import android.content.pm.PackageManager
import android.location.Geocoder
import android.os.Bundle
import android.view.View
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
    private val drawnPolygons = mutableListOf<Polygon>()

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

        bindControls()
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
        toggleSettings.setOnClickListener { setSettingsCollapsed(!settingsCollapsed) }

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
            if (minutes > DriveTimeLimits.ISOCHRONE_MAX_MINUTES) {
                "Sampling road drive times for $timeLabel. Public isochrone services stop at 60 minutes…"
            } else {
                "Finding everywhere reachable by car within $timeLabel…"
            },
        )
        executor.execute {
            try {
                val result = isochroneClient.fetch(origin.latitude, origin.longitude, minutes)
                runOnUiThread {
                    if (serial != requestSerial) {
                        return@runOnUiThread
                    }
                    drawPerimeter(map, origin, result)
                    val from = if (startLabel.isBlank()) "" else " from $startLabel"
                    val prefix = if (minutes > DriveTimeLimits.ISOCHRONE_MAX_MINUTES) {
                        "Times over 60 minutes use sampled road drive times. "
                    } else {
                        ""
                    }
                    setStatus("${prefix}Highlighted area is reachable by car within ${IsochroneParser.formatDriveTime(minutes)}$from.")
                    computeButton.isEnabled = true
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (serial != requestSerial) {
                        return@runOnUiThread
                    }
                    clearPolygons()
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

    private fun setStatus(message: String) {
        statusView.text = message
    }
}
