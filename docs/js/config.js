// Public runtime settings for the static site.
// Leave the keys empty in git. The GitHub Pages workflow can fill
// googleMapsApiKey from the repository secret GOOGLE_MAPS_API_KEY.
// For local use, paste a key into Map key settings, or edit this file and do not commit the key.
window.DRIVE_TIME_CONFIG = {
  googleMapsApiKey: "",
  openRouteServiceApiKey: "",
  valhallaIsochroneUrl: "https://valhalla1.openstreetmap.de/isochrone",
};
