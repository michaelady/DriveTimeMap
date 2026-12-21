import fs from "node:fs";
import path from "node:path";

const configPath = path.resolve("docs/js/config.js");
const mapsKey = process.env.GOOGLE_MAPS_API_KEY || "";
const orsKey = process.env.OPENROUTESERVICE_API_KEY || "";

const contents = `// Generated for GitHub Pages. Do not commit real keys.
window.DRIVE_TIME_CONFIG = {
  googleMapsApiKey: ${JSON.stringify(mapsKey)},
  openRouteServiceApiKey: ${JSON.stringify(orsKey)},
  valhallaIsochroneUrl: "https://valhalla1.openstreetmap.de/isochrone",
};
`;

fs.writeFileSync(configPath, contents);
console.log(
  mapsKey
    ? "Wrote Google Maps key into the Pages artifact config."
    : "No GOOGLE_MAPS_API_KEY secret was set; the published site will ask for a key.",
);
