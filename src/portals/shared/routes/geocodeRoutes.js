import express from "express";
import fetch from "node-fetch";

const router = express.Router();

const NOMINATIM_HEADERS = { "User-Agent": "Reparv/1.0 (contact@reparv.in)" };
const PLACES_SEARCH = "https://places.googleapis.com/v1/places:searchText";
const PLACES_AUTOCOMPLETE = "https://places.googleapis.com/v1/places:autocomplete";
const PLACES_FIELDS = "places.id,places.displayName,places.formattedAddress,places.location,places.addressComponents";

// Read per request so the key can be changed without code changes
const googleKey = () => process.env.GOOGLE_MAPS_API_KEY || "";

/** Google place in the same shape the apps already read from Nominatim. */
const fromPlace = (p) => {
  const name = p.displayName?.text || "";
  const address = p.formattedAddress || "";
  const postcode = p.addressComponents?.find((c) => c.types?.includes("postal_code"))?.longText || "";
  return {
    place_id: p.id,
    lat: String(p.location.latitude),
    lon: String(p.location.longitude),
    display_name: name && !address.startsWith(name) ? `${name}, ${address}` : address,
    address: { postcode },
  };
};

/** Google Places text search. Returns [] when nothing matches; throws when Google refuses. */
const searchGoogle = async (query) => {
  const response = await fetch(PLACES_SEARCH, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": googleKey(),
      "X-Goog-FieldMask": PLACES_FIELDS,
    },
    body: JSON.stringify({ textQuery: query, regionCode: "IN", pageSize: 5 }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error?.message || `Google HTTP ${response.status}`);
  return (data.places || []).filter((p) => p.location).map(fromPlace);
};

const nominatim = async (path, params) => {
  const url = `https://nominatim.openstreetmap.org/${path}?${new URLSearchParams({ format: "json", addressdetails: "1", ...params })}`;
  const response = await fetch(url, { headers: NOMINATIM_HEADERS });
  if (!response.ok) throw new Error(`Nominatim HTTP ${response.status}`);
  return response.json();
};

// Address / place search -> [{ place_id, lat, lon, display_name, address: { postcode } }]
router.get("/geocode", async (req, res) => {
  const query = String(req.query.q || "").trim();
  if (!query) return res.status(400).json({ error: "Missing query" });
  if (query.length > 200) return res.status(400).json({ error: "Query too long" });

  try {
    if (googleKey()) {
      try {
        const results = await searchGoogle(query);
        if (results.length) return res.json(results);
      } catch (err) {
        console.error("Google place search failed, using OpenStreetMap:", err.message);
      }
    }
    res.json(await nominatim("search", { q: query }));
  } catch (err) {
    console.error("Geocode error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Suggestions while typing -> [{ place_id, title, sub }]. Needs the Google key; empty list without it.
router.get("/autocomplete", async (req, res) => {
  const input = String(req.query.q || "").trim();
  if (input.length < 2 || input.length > 200 || !googleKey()) return res.json([]);

  try {
    const response = await fetch(PLACES_AUTOCOMPLETE, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": googleKey() },
      body: JSON.stringify({ input, includedRegionCodes: ["in"], languageCode: "en" }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data?.error?.message || `Google HTTP ${response.status}`);
    res.json(
      (data.suggestions || [])
        .map((x) => x.placePrediction)
        .filter(Boolean)
        .slice(0, 6)
        .map((p) => ({
          place_id: p.placeId,
          title: p.structuredFormat?.mainText?.text || p.text?.text || "",
          sub: p.structuredFormat?.secondaryText?.text || "",
        })),
    );
  } catch (err) {
    console.error("Autocomplete failed:", err.message);
    res.json([]); // suggestions are a convenience; typing and Search still work
  }
});

// A suggested place -> same shape as /geocode results (one item)
router.get("/place", async (req, res) => {
  const id = String(req.query.id || "");
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(id)) return res.status(400).json({ error: "Invalid place id" });
  if (!googleKey()) return res.status(503).json({ error: "Place lookup is not configured" });

  try {
    const response = await fetch(`https://places.googleapis.com/v1/places/${id}`, {
      headers: { "X-Goog-Api-Key": googleKey(), "X-Goog-FieldMask": "id,displayName,formattedAddress,location,addressComponents" },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.location) return res.status(404).json({ error: "Place not found" });
    res.json(fromPlace(data));
  } catch (err) {
    console.error("Place lookup failed:", err.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Point -> { display_name, address: { postcode } }  (OpenStreetMap: Google reverse needs the Geocoding API)
router.get("/reverse", async (req, res) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return res.status(400).json({ error: "Missing or invalid lat/lon" });
  }

  try {
    res.json(await nominatim("reverse", { lat, lon }));
  } catch (err) {
    console.error("Reverse geocode error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
