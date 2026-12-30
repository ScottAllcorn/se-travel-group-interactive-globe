# Danube Route Geometry

The sample cruise path is the OpenStreetMap Danube main-stream centerline from Budapest upstream to Regensburg. The globe draws the coordinates stored on the sample trip in D1. The GeoJSON files in this folder are the build outputs for that same line.

## Source

- Dataset: OpenStreetMap, waterway relation 89652, `Danube` / `Donau` / `Duna`
- Relation tags: `type=waterway`, `waterway=river`
- Members used: ways with role `main_stream` only
- Access: Overpass API
- Endpoint used for this build: `https://maps.mail.ru/osm/tools/overpass/api/interpreter`
- OSM base timestamp: `2026-12-30T04:19:19Z`
- Retrieved: 30 December 2026
- Landing extensions retrieved 30 December 2026, OSM base timestamp `2026-12-30T15:03:06Z`, from the same `main_stream` relation

Overpass query:

```
[out:json][timeout:180];
rel(89652);
way(r:"main_stream")(47.30,11.70,49.20,19.30);
out geom tags;
```

The query returned 211 main-stream ways and 3,421 vertices. Those ways form one connected chain with no forks.

## License

© OpenStreetMap contributors. OpenStreetMap data is available under the Open Database License (ODbL): https://www.openstreetmap.org/copyright

## Channel choices

The `main_stream` members are the mapped main channel. Side arms and canals that are not `main_stream` were left out, including the Donaukanal, the Neue Donau, the Szentendrei-Duna, the Mosoni-Duna, and other named side arms.

Through Budapest the line follows the main Duna beside Margaret Island. Through Vienna it follows the Donau. At Szentendre it follows the main Danube east of Szentendre Island; Szentendre town itself sits on the Szentendrei-Duna side arm, about 3 km west of that main channel.

Between river kilometres 1850.2 and 1811, large ships do not use the old Danube. The Hungarian Danube navigation chart states that this stretch is not used for navigation and that the fairway runs through the Gabčíkovo locks. The relation marks that navigable bypass as `main_stream`, including ways tagged `waterway=canal` and named Dunaj or Gabčíkovo canal. The rebuilt route follows that fairway.

Sources for the Gabčíkovo fairway:

- Hungarian Danube navigation chart, 1560.6–1433.2 fkm: https://www.lodoupodunaji.sk/doc/map/hu_mapa_dunaja_1558_1433.pdf
- Gabčíkovo waterworks description: the bypass canal serves as the navigation canal, and navigation no longer uses the main river over about 40 km. https://www.gabcikovo.gov.sk/old.gabcikovo.gov.sk/doc/present/gab_monit_en_text.pdf

## Processing

1. Downloaded relation 89652 `main_stream` ways in the Budapest–Regensburg bounding box.
2. Stitched the ways in order from the downstream end south of Budapest, then extended the chain south to the Budapest cruise pier and west to the Regensburg cruise berths. The clipped line runs upstream from Budapest to Regensburg.
3. Kept every OpenStreetMap vertex on the clipped line. That full-detail line has 2,739 points.
4. Also wrote a Douglas–Peucker simplification with a 25 m tolerance. That overview line has 1,006 points and stays within 25 m of the full line.
5. Stored the full-detail line on the sample trip, because 2,739 points is small enough for the trip payload and close zoom needs the mapped vertices. The globe draws those vertices directly, without a spline that could leave the channel.
6. Placed each port flag on the main-stream centerline nearest the cruise landing. The landing sits on the bank, so the flag is the nearest centerline vertex:
   - Budapest `19.049199, 47.490694`, 152 m from MAHART International Pier 1
   - Vienna `16.407493, 48.227097`, 173 m from the Handelskai / Reichsbrücke landing
   - Krems `15.580000, 48.398863`, 223 m from Donau Schiffsstation Krems Nr 39
   - Passau `13.459492, 48.576935`, 87 m from cruise berth A14
   - Regensburg `12.104351, 49.020558`, 58 m from the Donaulände cruise berths
7. Re-derived the scenic extents on the same line:
   - Danube Bend: Szentendre reach to Esztergom, passing Visegrád. 105 points.
   - Wachau Valley: the new Krems snap to the main-stream point nearest Melk Donau Station 10. 160 points.
8. Placed the scenic flags on the river inside those stretches:
   - Danube Bend `18.966787, 47.791596`
   - Wachau Valley `15.418883, 48.361482`

Files:

- `data/danube-budapest-regensburg-detail.geojson` — full-detail clipped centerline
- `data/danube-budapest-regensburg.geojson` — 25 m simplified centerline
- `scripts/build-danube-route.py` — stitch, clip, simplify, and snap

The close-zoom regional river overlay uses this same OpenStreetMap centerline between Budapest and Regensburg. Past each cruise end, the pale river follows a short OpenStreetMap main-stream extension from the same relation and then joins the Natural Earth river. Those extensions now start at the Budapest and Regensburg cruise snaps. The landing stretches were retrieved 30 December 2026 with OSM base timestamp `2026-12-30T15:03:06Z`.

## Runtime

The globe does not load these GeoJSON files. The authenticated trips API returns the full-detail coordinates stored on the sample trip. Re-running `sql/seed-sample-danube.sql` replaces that trip with the current route, stops, and scenic segments.
