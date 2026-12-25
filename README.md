# DriveTimeMap

DriveTimeMap shows how far you can travel from a chosen start in a chosen time, in every direction. The reachable area is drawn as a perimeter on the map. You can choose driving, public transport, or bike. Driving and bike follow the road or bicycle network. Public transport joins places a free transit service says are reachable. The result is not a plain circle.

The project contains:

- a static website in `docs/`, meant for GitHub Pages at [https://michaelady.github.io/DriveTimeMap/](https://michaelady.github.io/DriveTimeMap/)
- a Kotlin Android app in `android/`

Owner: Adrian Voinea (`michaelady`).

## What you can do

On the website and in the Android app you can:

- see a Google Map that opens on the current location and uses that point as the start
- if location permission is denied or the location is unavailable, see a wide map view that is not treated as the current location
- set or change the start by clicking or tapping the map, searching for a place or address, or using the device location
- see a short first-visit introduction, and reopen it later with How this works
- choose driving, public transport, or bike
- choose a travel time from 5 minutes to 10 hours, using hours and minutes (default 15 minutes)
- draw the reachable perimeter for that mode and time
- open a dedicated accommodation search page, choose dates, guests, facilities, and either the full reachable area or only its outer edge, then see listing cards with photos and details
- hide the settings panel so the map can use the freed space, then show the settings again
- see loading, error, and empty states on desktop and phone layouts

## How the perimeter is computed

Google Maps JavaScript API and the Maps SDK for Android draw the map. They do not include a simple built-in isochrone call.

DriveTimeMap asks a public routing service for a perimeter that matches the chosen mode:

1. **Driving, up to 60 minutes:** the public Valhalla isochrone service at `https://valhalla1.openstreetmap.de/isochrone`, costing `auto` (car). This works from a static GitHub Pages site and from the Android app. It needs no second API key, and the public server allows browser requests.
2. **Bike, up to 60 minutes:** the same public Valhalla isochrone service, costing `bicycle`.
3. **Bike or driving, over 60 minutes:** sampled public OSRM tables. Driving uses the car profile. Bike uses the bike profile at `https://routing.openstreetmap.de/routed-bike/` and `https://router.project-osrm.org/`.
4. **Public transport, up to 60 minutes:** the free Transitous MOTIS service at `https://api.transitous.org/api/v6/one-to-all`. The outline is the outer edge of places that service says are reachable by public transport and walking connections. The public Valhalla server reports no transit data, so its multimodal result is not used. If Transitous returns no usable connections, or the time is over 60 minutes, the app says public transport could not be computed and does not draw a driving or bike area instead.
5. **Optional driving isochrone, still up to 60 minutes:** if you add an OpenRouteService key, driving tries OpenRouteService first and falls back to Valhalla if that request fails. Bike and public transport do not use that key.

What is blocked:

- `https://valhalla1.openstreetmap.de/isochrone` accepts 60 minutes and rejects 61 minutes and above with `Exceeded max time: 60`.
- The same public Valhalla expansion endpoint also stops at 60 minutes.
- The public Valhalla matrix endpoint rejects paths longer than 150 km, so it cannot cover a multi-hour drive.
- The free OpenRouteService isochrone API also limits driving profiles to 1 hour, and it needs a key Adrian does not have to provide for the default setup.
- GraphHopper, Geoapify, Mapbox, and TravelTime isochrone APIs need keys that are not in this project.

What still works:

- 5 to 60 minutes still use a Valhalla road-network isochrone.
- 61 to 600 minutes use sampled OSRM driving times. The result is a road-network perimeter, not a circle, and the apps say that times over 60 minutes use sampled drive times.
- If the long-drive sampling fails, times out, or returns too few reachable road points, the apps show an error and do not draw a substitute circle.

Tradeoff:

- Both Valhalla and OSRM use OpenStreetMap road data and typical speeds. They do not use live Google traffic.
- A sampled perimeter is coarser than a full isochrone. It can miss a narrow road corridor between sample directions.
- A drive over 60 minutes takes several public table requests. In a live check, a 2-hour Bucharest perimeter took about 50 seconds and a 10-hour Bucharest perimeter also took about 50 seconds. Each table response was a few kilobytes, and the drawn polygon stayed small enough for the browser and the Android app. The apps stop a long-drive request after about 2 minutes and show an error if the public servers are too slow.
- The public servers are shared community infrastructure. They are practical for personal use and a public demo, and they can be rate-limited.
- An OpenRouteService key gives you your own quota for drives up to 60 minutes only. The key would be visible in a static site, so restrict it if the service allows that.
- The perimeter is only as good as the road data and the chosen time. Ferries, closures, and live congestion can differ from a real drive.

The site never draws a circle and labels it as a drive-time area. If the routing service fails, it shows an error.

## Keys you must provide

Do not commit API keys, tokens, or signing keys.

| Key | Required? | Used for |
| --- | --- | --- |
| Google Maps JavaScript API key | Yes, for the website map | Map, place search, and geocoding in the browser |
| Maps SDK for Android key | Yes, for the Android map | Map tiles in the Android app |
| OpenRouteService key | No | Optional alternate isochrone source for drives up to 60 minutes |

A browser Maps key is visible to anyone who opens the site. Restrict it by HTTP referrer. An Android Maps key should be restricted to the app package name and signing certificate.

The website can load without an OpenRouteService key. It cannot draw a Google Map without a Maps key. If the key is missing or rejected, the page shows a clear message instead of a broken map.

## Add the website Google Maps key

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create or select a project.
2. Enable billing if Google requires it for Maps usage.
3. Enable these APIs:
   - Maps JavaScript API
   - Places API (New)
   - Geocoding API
   A Maps Demo Key already supports Maps JavaScript API, Places API (New), and Geocoding API v4. The website uses those APIs. It does not call the legacy Geocoding or Places services.
4. Create an API key.
5. Edit the key:
   - Application restrictions: **HTTP referrers (websites)**
   - Website restrictions:
     - `https://michaelady.github.io/DriveTimeMap/*`
     - `http://localhost:8080/*` for local testing
     - `http://127.0.0.1:8080/*` if you use that host
   - API restrictions: restrict the key to Maps JavaScript API, Places API (New), and Geocoding API.
6. Give the key to the site in one of these ways. Prefer the GitHub secret for the public site.

### Public GitHub Pages site

After the GitHub repository exists:

1. Open the repository on GitHub.
2. Go to **Settings → Secrets and variables → Actions**.
3. Add a repository secret named `GOOGLE_MAPS_API_KEY` with the Maps key.
4. Optional: add `OPENROUTESERVICE_API_KEY` if you want that fallback source.
5. Re-run the **Deploy GitHub Pages** workflow, or push to `main`.

The workflow writes the secret into the published `docs/js/config.js` artifact only. The committed `docs/js/config.js` stays empty.

### Local website

From the repository root:

```bash
python3 -m http.server 8080 --directory docs
```

Then open [http://localhost:8080/](http://localhost:8080/).

To supply a key locally, either:

- click **Map key settings** and paste the key (it is stored in that browser), or
- put the key in `docs/js/config.js` for your own machine and do not commit that change.

The committed `docs/js/config.js` keeps the key empty.

You can also open **Map key settings** on the published site for a private test, but visitors will not see a map until the published config contains a restricted key.

## Run the website locally

```bash
npm test
npm run test:live
python3 -m http.server 8080 --directory docs
```

`npm test` checks the perimeter parsing and request rules without any key. `npm run test:live` calls the public Valhalla service for a 15-minute Bucharest perimeter and the public OSRM table service for 2-hour and 10-hour perimeters.

Use a local server. Opening `docs/index.html` as a `file://` page can block the drive-time request.

Asset paths are relative (`./css/app.css`, `./js/app.js`), so the same files work under `/DriveTimeMap/`.

## Enable GitHub Pages

This repository is prepared for GitHub Pages at [https://michaelady.github.io/DriveTimeMap/](https://michaelady.github.io/DriveTimeMap/).

1. Add the `GOOGLE_MAPS_API_KEY` Actions secret described above.
2. In the GitHub repository, open **Settings → Pages**.
3. Set **Source** to **GitHub Actions**.
4. After this work is on `main`, run the **Deploy GitHub Pages** workflow, or push to `main`.
5. The workflow publishes the `docs/` folder.

The deploy job runs only for `main`. A pull request does not publish the site.

Other Pages sources also work:

- **Deploy from a branch, folder `/docs`:** GitHub serves `docs/` at the same `/DriveTimeMap/` URL. Put the Maps key in the published config yourself, because branch publishing does not read the Actions secret. Do not commit the key. For a public site, prefer the Actions workflow.
- **Deploy from a branch, folder `/` (root):** the root `index.html` redirects to `./docs/`, so the site opens at `https://michaelady.github.io/DriveTimeMap/docs/`.

The workflow file is already in the repository. It does not assume the GitHub repository already exists; it runs after you create that repository and push `main`.

## Build the Android app

Requirements: JDK 17 or newer, and an Android SDK with platform 35.

1. Copy `android/local.properties.example` to `android/local.properties`.
2. Set `sdk.dir` to your Android SDK path.
3. Create a Google Maps key for Android:
   - Enable **Maps SDK for Android**
   - Application restrictions: **Android apps**
   - Package name: `io.github.michaelady.drivetimemap`
   - Add the SHA-1 of the certificate that signs the build. For a local debug build, that is the debug keystore SHA-1.
4. Put the key in `android/local.properties`:

```properties
sdk.dir=/path/to/Android/sdk
MAPS_API_KEY=your_android_maps_key
```

You can also set the `MAPS_API_KEY` environment variable instead of putting the key in `local.properties`.

Optional: set `OPENROUTESERVICE_API_KEY` the same way.

5. Build a debug APK:

```bash
cd android
./gradlew assembleDebug
```

The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`.

`android/local.properties` is gitignored. If the Maps key is missing, the debug build still succeeds and the app shows a message instead of a blank map.

Release signing keys are not included. Create and store those yourself if you publish the app.

## Project layout

```text
docs/                  GitHub Pages website
docs/js/isochrone.js   Drive-time request and GeoJSON conversion
docs/js/places.js      Geocoding API v4 and Places API (New) search
docs/stays.html         Dedicated accommodation search page
docs/js/accommodation.js  OpenStreetMap accommodation search inside the perimeter
docs/js/stay-photos.js    Listing photos from OpenStreetMap, Wikidata, and Wikimedia Commons
android/               Kotlin Android app
tests/                 Website perimeter tests
scripts/inject-maps-key.mjs
.github/workflows/deploy-pages.yml
```

## Limitations

- A Google Maps key is required before either map can load.
- Drive and bike times use OpenStreetMap routing, not Google live traffic.
- Public isochrone services used here stop at 60 minutes. Longer drives and bike trips, up to 10 hours, use sampled OSRM times and are coarser than a full isochrone.
- Public transport uses the free Transitous service and is limited to 60 minutes. If that service has no usable connections for the start, the apps say so and do not draw a driving or bike area instead. The outline joins reachable stops, so it is coarser than a full transit isochrone.
- Long sampled requests can take several seconds and depend on public demo servers.
- Place search on the website uses Geocoding API v4 for an address lookup and Places API (New) for suggestions. The Android app looks up a typed place with the device Geocoder, which does not send the Maps key.
- Accommodation pins come from OpenStreetMap through the public Overpass API, then only places whose coordinates fall inside the reachable perimeter are kept. Periphery mode keeps places in the outer 25% of the reach from the start toward the perimeter edge. Facility filters use OpenStreetMap tags, which can be incomplete. Photos come from OpenStreetMap image links, Wikidata, Wikipedia, or Wikimedia Commons when the name and location match. A place without a real photo shows an OpenStreetMap map thumbnail. Google Places search can add a rating when the Maps key allows it. The current demo key returns ratings but not place photos, and Static Maps is not enabled on that key. Places lookups are cached and stop if the quota is hit. The apps do not scrape Booking.com, Airbnb, or other booking sites, and they do not show prices. Live prices and availability open on those sites with the chosen dates and guests.
- GitHub Pages cannot hide a browser Maps key. Referrer restrictions are required.
