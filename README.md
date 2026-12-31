# Your year on the map

Turns a Google Maps Timeline export into a 45-second 1080x1920 map video for Instagram Reels, or still images for Stories: the whole year and one per city (up to 6). It runs fully in the browser; the file is never uploaded.

- `docs/`: the website (no build step).
- Timeline exports (`*.json`), videos and images (`*.mp4`, `*.png`) are in `.gitignore`.
- `node check.mjs`: checks the parser, video script and demo routes.

## Privacy and security

- Your file is read in the page and kept in memory only. No cookies, storage, analytics or server.
- A Content Security Policy blocks every network address except the CDN files below and the map tiles.
- The two libraries are pinned to one version with an integrity hash, so a changed file will not run.
- Car, motorcycle, bus, taxi, train and metro lines are moved onto roads and tracks inside the page (`docs/roads.js`), using the same map tiles. No routing service is used. This loads detailed map tiles (up to 5 km wide, at most 130 per year of data) where you took a vehicle, and wider ones (up to 10 km, at most 60) for the long stretches between. The small roads in them are only used to find the way; they are never drawn.
- The map server (OpenFreeMap) sees which map areas your browser loads, and your IP address. So does the CDN (jsDelivr) for your IP address.

## Run locally

```powershell
python -m http.server 8000 -d docs
```

## GitHub Pages

Push this folder to a GitHub repository, then set Settings > Pages > Deploy from a branch > `main`, folder `/docs`.

## Credits

Map tiles: OpenFreeMap / OpenMapTiles. Map data: © OpenStreetMap contributors (ODbL). Home screen demo weeks are made up; their roads come from OSRM and routing.openstreetmap.de, their rail tracks from the Overpass API.

## Not verified

- The video, live playback, demo animation and screen transitions were not watched in motion. Only still frames were checked.
- The story image sheet (swipe and download) was not tried on a real phone.
- A city image shows only trips that stay within 25 km of the city's busiest spot, so journeys between cities are on the whole-year image only. City names come from the map tiles; a suburb can carry the name of the bigger city next to it.
- Video download was not tried on a real phone. Safari and Firefox were not tried. The screen wake lock never ran.
- iPhone export support was built from third-party parser code, never tried with a real iPhone file. The export steps in the guide come from third-party guides.
- Only tested with one real Timeline file, with one year and no flights. Flight drawing is checked with made-up data only.
- On a slow connection, parts of the live map can stay blank for a moment until tiles arrive.
- Not uploaded to Instagram. Text placement against the Reels buttons is estimated.
- Distances and travel modes are Google's guesses. Between two recorded points, vehicle lines follow the shortest likely road, and prefer roads your other trips use. That can be the wrong road, and one-way streets are not considered. Only where no road connects the points, the path stays a straight line.
