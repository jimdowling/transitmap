# Transitmap

**Before installing in Hopsworks**, [download the Stockholm images into `./landmateriet/`](landmateriet/README.md).
The repository includes the [image manifest](landmateriet/stockholm.json). The 90 GeoTIFFs (60.5 GB) are a separate download.

Open **Apps → transitmap** in the Hopsworks project. The interface and microphone default to Swedish. Use **EN** in the header to open the English version or **SV** to return to Swedish. The live map starts at your current position if the browser confirms you have already granted location access. Otherwise it starts at Odenplan in Stockholm without prompting. Use **Min plats** to request your position, or tap the map to choose a starting point. Tap a vehicle for its next stops. Type a question or tap the microphone and speak. Recording ends after about 1.1 seconds of quiet following speech, a second tap, or 15 seconds. The microphone and browser location need trusted HTTPS.

- When location is available, **Från** starts with the nearest metro or train station where you can board. The browser compares straight-line distances to the platforms in the timetable. Enter a different stop to override it, or clear **Från** to search around the map point. Use **Min plats** with an empty **Från** to restore automatic selection.
- In **Till**, type a destination such as “Slussen”, a line number or a question. Both fields suggest stop names after two characters. Try “När går fyran?” and choose a direction, or “Buss 4 mot Radiohuset”. Choosing **Svenska** or **English** in the language menu opens the app in that language and sets the microphone language to match. **Auto (tal)** detects speech while keeping the current interface language. The input meter should move while you speak. Check browser permissions and the microphone input if it stays empty. You can edit the transcript.
- Type a line number or a destination in the header field **Linje / mål** to show only those vehicles, on the live map and in 3D. Try “4”, “Slussen”, “buss 4” or “4 mot Radiohuset”. A number must match in full, including any letter suffix. For a destination the start of each word is enough, and accents do not matter. The filter works with the vehicle type buttons on the 2D map. In 3D the followed vehicle always stays. Press Enter or tap **Visa på kartan** to fit the matching vehicles in view. Clear with **×** or Escape.
- The map opens with the [OpenFreeMap Liberty street map](https://openfreemap.org/quick_start/). Select **Flygbild** on the right for Lantmäteriet aerial photos, then **Karta** to return to Liberty. The switch works in both live view and history at zoom 13 and above. **Förhandsvisning** means that only lower-resolution previews are available. The street map remains available outside aerial coverage or if the imagery fails to load.
- Tap the map to position the blue dot, then open **★ Favoriter** and choose **Spara den blå punkten**. You can also right-click a map point or choose **Spara som favorit** in a stop's menu. Name the place and select **Spara**. The nearest boarding stop is chosen using straight-line distance.
- On Hopsworks, favorites follow your signed-in account. If you have older pins in this browser, choose **Importera favoriter från den här webbläsaren** to move them into your list. A saved pin within five meters takes precedence.
- Local runs share one list in `data/favorites.json`, excluded from Git. On Hopsworks the single app worker stores all lists in `Resources/transitmap-data/favorites.json` outside the code directory so upgrades preserve them. The app uses signed Hopsworks identities to separate lists. Anyone with direct read access to that project file can see all lists.
- Open **★ Favoriter** and choose **Spara bara Från** to save the selected station or **Spara Från → Till** to save both stops. Choose a name and tap **Spara**. For a nickname or spoken question, search first so the app can resolve the stops. Selecting a saved journey runs a new search. Selecting a saved start clears **Till** and shows services from that stop.
- Tap a star pin to start from a saved place. Walking time counts from the pin to the nearest stop. Use **Till** beside a saved place to use that stop as the destination. The pencil renames a favorite. Tap **Ta bort** beside a favorite and confirm to remove it.
- The blue dot marks your starting point. A green **Kliv på här** pin marks the boarding stop for the first departure. Match each map pin's letter to the letter beside the stop name in the results. Tap a pin to find its departures or tap a departure to see your starting point and that stop together. When asked for a direction, choose one first.
- On a phone, tap **Sök avgång** to collapse or reopen the panel. Scroll through departures inside the panel and select a stop to center the map.
- Type in **Från** or **Till** to find a favorite by name. Starred matches show the nearest stop and distance. Select one to use that stop. In **Från**, the blue dot also moves to the saved location. Ordinary stops appear below favorites after two characters. For example, type “sodra” to find “Södra station”. Tap a match or select it with the arrow keys and Enter. Escape dismisses the list.
- Search between two stops and choose **Spara länk** to copy or share the journey, or follow the phone instructions to add a home screen shortcut. Opening `?from=Liljeholmen&to=Medborgarplatsen` in the app runs a fresh search. The URL saves the public stops and language only. Walking time from a private pin and line filters are omitted. The link still requires access to the Hopsworks app.
- With **Från** selected, **Sök avgång** groups lines by transport type for reachable departures in the next 90 minutes. Tap a line number to see departures. With **Från** empty, the app suggests up to three lines within 2 km of the map point. It sends the origin and map point to Hopsworks when they change and once a minute while suggestions are visible. Selecting a line uses its number and transport mode directly and skips the LLM.
- Tap **×** beside the microphone or press Escape in the departure field to clear the search, results and boarding pins. Your location and map filters stay selected.
- Buses have a golden yellow fill. Metro colors follow [SL's line groups](https://www.regionstockholm.se/4a272e/contentassets/d6c4da12e11843c0ab8249c297dfd8fe/fakta-om-sl-och-lanet-2020.pdf#page=53). Lines 10 and 11 are blue, 13 and 14 red, and 17, 18 and 19 green.
- Tap a color under **Försening (min)** to show only vehicles in that delay range. Tap it again to clear the delay filter. The line and vehicle type selections stay in effect. **Visa på kartan** brings all matching vehicles into view.
- Vehicle borders show predicted delay at the next stop, or the recorded delay at the selected stop during replay. When a prediction is missing, a live marker can use the last confirmed departure delay for the same trip and service day for up to seven minutes. The label **vid senaste avgång** identifies this fallback. The five shades run from orange to deep red for delays under 1 minute, 1 to under 3, 3 to under 5, 5 to under 10, and 10 minutes or more. White means early, on time or no known delay. Tap a live vehicle to see the exact delay.
- A green ring indicates a vehicle reported at the nearest stop by SL. **Beräknade positioner** interpolate straight lines between scheduled stops. **GPS** shows observed vehicles from SL Regional, with Sweden 3 as the fallback. Markers are thinned at lower zoom levels.
- Type or say “tbana till centralen” for the metro to T-Centralen or “bussen till kungsan” for a bus to Kungsträdgården. The heading shows how the app interpreted your question. Set your location with **Min plats** or tap the map.
- “Båt till stan” searches for the nearest reachable pier with a ferry ending at Klara Mälarstrand, Nybroplan, Slussen or Strömkajen. The results show the arrival pier and, when different, the sign on the boat. For example, line 82 can show **Djurgården** on its return to Slussen.
- Departures first use the nearest reachable stop for each line and destination, then sort by departure time. The search covers six hours. The usual 2 km radius does not apply to city-bound ferry searches. Walking times assume 1.3 m/s straight-line travel. An explicit origin skips the walk estimate. A time marked **Enligt tidtabell** has no live prediction.
- Whisper transcribes up to 16 seconds of audio in memory. Results appear as text. Exact stop pairs, including opened journey links, use the timetable directly. For free-text requests the app sends both fields, selected coordinates rounded to four decimal places, ten nearby stops with distances and all distinct SL stop names to the default provider through the Hopsworks LLM gateway. Allow about 29,000 input tokens per request for a timetable with 5,094 names. The app does not save audio or location history. Browsers fetch the basemap from [OpenFreeMap](https://openfreemap.org/).
- Try “till Medborgar Plottsen” or “från Plattan till Medborgarplatsen”. A local parser handles simple requests during gateway outages.
- For a named destination, the planner checks direct trips and connections with up to two changes over the next six hours. For example, enter **Liljeholmen** and **Medborgarplatsen**. A possible journey takes the red line towards T-Centralen and changes at Slussen to the green line. Tap each leg to locate the boarding stop, or **Visa målet** to locate the destination.
- The planner checks live arrival and departure predictions at search time and excludes cancelled trips and skipped stops. It uses the boarding delay for missing arrival predictions and falls back to the timetable without a prediction. Choose **Uppdatera resan** to check again before leaving. Times between legs include walking between platforms.
- Changes require stops with the same name within 500 metres. The minimum transfer time is two minutes or a minute plus the straight-line walk at 1.2 metres per second, whichever is longer. This estimate does not include specific stairs or lift routes. With a named origin, a connection must save at least two minutes over a direct journey. With only a GPS origin, reachable direct departures take priority. Two changes are considered when no one-change option qualifies.

## 3D map

Tap a vehicle on the live map for its line, destination, delay and the age of its GPS report, then choose **Följ i 3D** to follow it through a 3D model of Stockholm.

- **Sluta följa** stops following and keeps the 3D map open. Tap another vehicle to follow that one, or **Hela staden** to see the whole model. From far away each vehicle has a round pin with its line number: tap a pin for the same card and **Följ**. **2D-karta** in the header returns to the 2D map at the same place.
- **Nu**, **Dag** and **Natt** set the light. Nu follows the real sun in Stockholm; the other two show the city by day or by night at any hour. The browser remembers the choice.
- Vehicles glide between GPS reports along their line, so they run some way behind the last report. Trams report about every 40 seconds and lag the most. Boats move freely.
- The button is disabled for vehicles outside the model. Commuter trains have no live GPS and cannot be followed.
- The browser needs WebGL 2. The 3D code and tiles load only when the 3D map is opened.

The code in [`city3d/`](city3d/) is adapted from [living-dc](https://github.com/asbadatala/living-dc) under its [MIT license](city3d/LICENSE). See [Build the 3D city](#build-the-3d-city) for the model.

## Historik

Select **Historik** in the header; the button then says **Live** and leads back to the live map. The date is the Stockholm service day. Trips after midnight can belong to the previous day.

On the live map, zoom in until the stop dots appear. Right-click a stop, boarding pin or departure result, then release and choose **Historiska förseningar**. On a touchscreen, press and hold it, or its name on the map: the delays open at once. The station summary opens with the median and maximum delays across all lines over the last 24 hours. Click outside the menu or press Escape to dismiss it.

- **Enskild tur** lists journeys by route and scheduled departure. The fraction shows how many stops have reported times. Press **Spela** to play at 60× speed, drag the time slider or tap a stop. The marker interpolates straight lines between stops using reported times where available and scheduled times for gaps. The list shows both times and labels missing reports.
- **Hållplatser · 24 h** starts with **Alla linjer**. Choose a line to narrow the results. **Medianförsening** and **Maxförsening** select the value used for the map and ranking. Search for a station or tap a marker to see both measures. Blue means early, green means under a minute late, orange means one to under five minutes late, red means at least five minutes late and gray means no reports.
- **Över tid** shows totals across all stops from the Delta archive. **Auto** picks the finest grouping that fits 36 bars, starting with service days, then Monday-based weeks, calendar months and years. Tap a bar to see its date range and reported departures. Select **Dag** for daily details near that period. Use **Tidigare** and **Senare** to page through longer histories. The first and last periods can be partial.
- Switch between minutes of positive delay and the number of late departures. Each reported boarding stop counts once per trip and stop sequence. Early departures do not cancel out delays. A dash means no reports.
- Delay is reported departure minus scheduled departure in seconds. A negative value means early. The count compares reports with departures due so far, excluding drop-off-only stops. Missing reports never count as zero. Nearby platforms with the same name are grouped. Distant namesakes keep separate stop IDs.
- The station popup has its own **Alla linjer** selector. It lists lines serving that stop over the last 24 hours. Pick a service to update the median, maximum, coverage and chart in the popup while keeping the map filter unchanged. Early and punctual departures count as on time. Late departures are grouped by completed minutes, from under a minute to 1–3, 4–5, 6–9 and 10 or more. Stops without reports show coverage only.

## Build and test

Use Linux with the architecture and libc of the app container, Python 3.12, Rust stable, Node.js 22, npm and unzip. Run from this repository.

```sh
python -m pip install maturin pytest 'fastapi>=0.115' gtfs-realtime-bindings requests PyMySQL polars 'rasterio>=1.4.4,<2' 'Pillow>=11'
bash build.sh
cargo test --locked
node --check app/static/map.js
node --check app/static/map3d.js
node --test tests/*.test.js
PYTHONPATH=app python -m pytest -q
```

The build produces a PyO3 extension in `app/event_engine.so` and places locked JavaScript dependencies and their licenses in `app/static/vendor/`. Both directories of build outputs are excluded from Git. Rebuild before deploying to a new platform.

## Deploy

Build and test the app first. From the repository root, download the images before starting the installer.

```sh
python download_landmateriet.py
```

With SSH access to the [Snurran backup](landmateriet/README.md#use-an-existing-copy), run `./download_landmateriet.sh` instead. You can also copy the 90 original TIFFs directly into [`./landmateriet/`](landmateriet/). Run `python download_landmateriet.py --check` to verify them offline. The installer checks sizes and SHA-256 checksums before connecting to Hopsworks.

Use the Hopsworks SDK matching the cluster with Apps, Feature Store and Model Registry support, plus `huggingface_hub`. Configure `hopsworks.login()` for a dedicated project and deployment identity. This app uses the Hopsworks 5.3 development APIs including app database access and the workload LLM client.

1. Select the project's default chat model in the Hopsworks LLM gateway. The current deployment uses the OpenAI provider. Choose a model with room for the station list.
2. For the live timetable and departure predictions, create two private secrets for the app owner. Use separate [GTFS Sweden 3](https://www.trafiklab.se/api/gtfs-datasets/gtfs-sweden/) keys named `TRAFIKLAB_GTFS_STATIC_KEY` and `TRAFIKLAB_GTFS_RT_KEY`. Use a fresh, dedicated quota. Never put keys in the application folder. Rotate credentials previously committed to repository history.
3. For live GPS and the archive including commuter trains, configure the app owner's private [GTFS Regional](https://www.trafiklab.se/api/gtfs-datasets/gtfs-regional/) keys as `TRAFIKLAB_REGIONAL_STATIC_KEY` and `TRAFIKLAB_REGIONAL_RT_KEY` before startup. Each dataset uses its own schedule and trip identifiers. For the actual departure times of commuter trains, save a free [Trafikverket open API](https://data.trafikverket.se/) key as `trafikverket_api_key`: the GTFS Sweden 3 feed has their timetable but no reports.
4. Run `python deploy.py` from the local checkout. The installer uploads the verified photos to `Resources/landmateriet/`. On a retry it skips completed uploads of the expected size. It registers [Whisper small](https://huggingface.co/Systran/faster-whisper-small) as `transitmap_whisper_small` version 1, creates the `transitmap` environment from `python-app-pipeline` on first use, uploads the app to `Resources/transitmap` and starts or redeploys a private custom app. Update an existing environment separately if `app-requirements.txt` changes.
5. Open the app URL with a trailing slash. Check `health` relative to the app URL for `ready: true`, then `api/map` for `feed`, `timetable`, `live`, `positions` and `updates`. Initial import takes longer than subsequent restarts. The first recording loads the pinned model from the registry.

Without both Sweden 3 keys, the live map uses [GTFS Sverige 2](https://www.trafiklab.se/api/gtfs-datasets/gtfs-sverige-2/) and [SL Transport](https://www.trafiklab.se/api/other-apis/sl/transport/) for stop observations and predictions. It checks for Sweden 3 secrets every 15 minutes. A valid saved timetable stays available when refresh fails.

### Stockholm aerial imagery

The app reads the installed images from the project's `Resources/landmateriet/` directory. For high-resolution imagery beyond the grid, optionally store your Geotorget system username and password as a two-element JSON array in the app owner's private Hopsworks secret `LANTMATERIET_ORTHO`.

For faster map loading, pre-render the 2,064 overview tiles once in the project's authenticated Hopsworks environment with the HopsFS project mount available.

```sh
python "$HOPSFS_DIR_PATH/Resources/transitmap/cache_stockholm.py"
```

The script reuses completed tiles and the installed originals. Tiles crossing the grid boundary can request additional imagery from Lantmäteriet. The cache survives app redeployments.

Both live and historical maps read 2,064 prepared JPEG tiles at map zooms 13–16. At closer zooms the server reads the relevant portions of the local GeoTIFFs, converts SWEREF 99 TM to Web Mercator and caches recent tiles in memory. Outside the cached area it queries Lantmäteriet on demand. Public previews are available if full images cannot be loaded. Imagery does not use Trafiklab requests.

### Build the 3D city

The 3D map reads its tiles from one archive, `city3d/stockholm.zip` (about 80 MB, excluded from Git). Make it with a [GTFS Sweden 3](https://www.trafiklab.se/api/gtfs-datasets/gtfs-sweden/) static file, which gives the shapes of the lines:

```sh
bash city3d/bake.sh <GTFS Sweden 3 static zip>
```

Set `PHOTOS` to the folder of the [aerial photos](landmateriet/README.md) to give the roofs their real colours: `PHOTOS=landmateriet bash city3d/bake.sh <GTFS zip>`. Roofs outside the photos, and all roofs without them, get a likely colour.

Roof shapes, towers and colours come from OpenStreetMap's building parts and tags. Other buildings get a likely roof, and a wall colour from the mixes in [`bake.json`](city3d/cities/stockholm/bake.json). Where the map gives no height, a building takes that of its neighbours of a like size. In the city centre this is typically 3 m off.

The script needs `uv`, `curl`, 4 GB of memory and 3 GB of disk. On a computer that is short of memory, set `BAKE_JOBS=2`. It keeps its downloads and results in `city3d/.work`, so a rerun continues from there.

`deploy.py` uploads the archive to `Resources/transitmap/city3d/stockholm.zip`, where the app reads it. Set `CITY3D_FILE` to read another file. A new archive replaces the old one without a restart. Without an archive the rest of the app works and the 3D map reports that it could not be loaded.

Map data: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) and [Overture Maps Foundation](https://docs.overturemaps.org/attribution/), both under ODbL. Heights: [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) by Mapzen on AWS. Roof colours: processed from Ortofoto © Lantmäteriet. Line shapes: Trafiklab and Samtrafiken. Keep these credits on the 3D map.

## Storage and request budget

One always-on app worker serves the UI, snapshots, voice and departures. It refreshes `sl_timetable` version 1, an offline Delta feature group keyed by service date, trip ID and stop sequence. Each refresh includes yesterday through two days ahead, Stockholm time. The app reads Delta on startup and checks for a new daily timetable after 06:00. Each static source is limited to one attempt per 23 hours.

The Rust engine keeps the latest complete snapshots in memory. Vehicle observations expire after 300 seconds and trip updates after 420 seconds. Browsers refresh every five seconds. All viewers share one poller targeting five seconds for GPS and 30 seconds for Sweden 3 departure predictions. GPS polling stops 12 seconds after the last live map request. Replay reads the archive independently.

The Hopsworks app table `feed_budget` serializes reservations before requests. The Sweden 3 budget has a capacity of 1,000 reads and replenishes one read per 96 seconds, at most 28,900 reads in 31 days. This includes failed attempts and SL requests. Repeated queries share cached SL departures for 45 seconds. With sustained use the poller slows down. Redeploy the existing app to preserve counters. Deleting its database or reusing its keys in another process invalidates the quota guarantee.

The Regional key covers both vehicle positions and background trip updates. The app allows one archive request every 180 seconds and a GPS burst of 1,500 requests that replenishes one request every 210 seconds. Together these stay below 30,000 Regional requests in 31 days. With continuous viewing, the app slows GPS requests when the burst runs out. The Regional timetable is downloaded when a service day is missing, at most twice per day. It upserts changes to `actual` and `delay_seconds`. Reported times require a past departure with explicitly zero uncertainty. A missing, skipped or cancelled event contributes no delay sample. Polling can miss events and unflushed reports can be lost on restart. The UI shows coverage for each journey and station.

## Departure storage and daily jobs

`sl_departures` version 5 stores GTFS Regional. Without both Regional keys, Sweden 3 uses version 6 and polls trip updates every 180 seconds while idle. Each feed has its own identifiers. Redeploying leaves earlier versions intact. When upgrading an existing archive, copy the earlier data for the same feed before switching versions. Run the new materialization job and verify the counts before pausing the old schedule.

- The app writes schedules and updates through the streaming feature group keyed by `service_date`, `trip_id` and `seq`. RonDB expires each row 24 hours after its scheduled departure (`departure_time` in UTC). Reports keep that timestamp. The app refreshes one shared MySQL snapshot after each collection cycle and filters out expired and future calls before computing stop statistics.
- The first insert schedules the Hopsworks materialization job at 03:15 daily in the scheduler's time zone. Spark creates and updates an unpartitioned Delta table with [liquid clustering](https://docs.delta.io/delta-clustering/) on `service_date` and `line`. On a fresh project, run the materialization job once under **Jobs** to populate the chart before the first scheduled run.
- The installer schedules `sl_departures_cluster_lines` at 04:15. This Spark job verifies the clustering columns in Delta and runs incremental `OPTIMIZE`. Use Spark for all writes to the clustered Delta table. Trino reads the archive.
- Enable Trino's Delta catalog, the online feature store, app database access and the `spark-feature-pipeline` environment. The deployment identity needs permission to create and schedule jobs. The app queries Trino at `GET api/history/totals` and caches totals for 15 minutes. The offline archive remains available for journey replay after online expiry.
