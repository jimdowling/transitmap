# Transitmap

Open **Apps → transitmap** in the Hopsworks project. The interface and microphone default to Swedish. Use **EN** in the header to open the English version or **SV** to return to Swedish. The map starts at Odenplan in Stockholm. Tap a vehicle for its next stops, use **Min plats** or tap the map to set the starting point. Type a question or tap the microphone and speak. Recording ends after about 1.1 seconds of quiet following speech, a second tap, or 15 seconds. The microphone and browser location need trusted HTTPS.

- Try “När går fyran?” and choose a direction, or “Buss 4 mot Radiohuset”. The speech menu offers **Svenska**, **English** and **Auto** independently of the page language. The input meter should move while you speak. Check browser permissions and the microphone input if it stays empty. You can edit the transcript.
- Type a line number in **Linje** to show only that line on the live map. The filter matches the full number, including any letter suffix, and works with the vehicle type buttons. Press Enter or tap **Visa på kartan** to fit the matching vehicles in view. Clear with **×** or Escape.
- On a phone, tap **Sök avgång** to collapse or reopen the panel. Scroll through departures inside the panel and select a stop to center the map.
- Buses have a golden yellow fill. Metro colors follow [SL's line groups](https://www.regionstockholm.se/4a272e/contentassets/d6c4da12e11843c0ab8249c297dfd8fe/fakta-om-sl-och-lanet-2020.pdf#page=53). Lines 10 and 11 are blue, 13 and 14 red, and 17, 18 and 19 green.
- Tap a color under **Försening (min)** to show only vehicles in that delay range. Tap it again to clear the delay filter. The line and vehicle type selections stay in effect. **Visa på kartan** brings all matching vehicles into view.
- Vehicle borders show predicted delay at the next stop, or the recorded delay at the selected stop during replay. The five shades run from orange to deep red for delays under 1 minute, 1 to under 3, 3 to under 5, 5 to under 10, and 10 minutes or more. White means early, on time or no current prediction. Tap a live vehicle to see the exact delay.
- A green ring indicates a vehicle reported at the nearest stop by SL. **Beräknade positioner** interpolate straight lines between scheduled stops. **GPS** shows observed vehicles from SL Regional, with Sweden 3 as the fallback. Markers are thinned at lower zoom levels.
- Departures first use the nearest reachable stop for each line and destination, then sort by departure time. The search covers 2 km and six hours. Walking times assume 1.3 m/s straight-line travel. An explicit origin skips the walk estimate. A time marked **Enligt tidtabell** has no live prediction.
- Whisper transcribes up to 16 seconds of audio in memory. Results appear as text. Each search sends the question, selected coordinates rounded to four decimal places, ten nearby stops with distances and all distinct SL stop names to the default provider through the Hopsworks LLM gateway. Allow about 29,000 input tokens per search for a timetable with 5,094 names. The app does not save audio or location history. Browsers fetch the basemap from [OpenFreeMap](https://openfreemap.org/).
- Try “till Medborgar Plottsen” or “från Plattan till Medborgarplatsen”. The app checks whether a trip calls at the destination after the boarding stop, including intermediate stations. It only lists direct trips. A local parser handles simple requests during gateway outages.

## Historik

Select **Historik** in the header. The date is the Stockholm service day. Trips after midnight can belong to the previous day.

- **Enskild tur** lists journeys by route and scheduled departure. The fraction shows how many stops have reported times. Press **Spela** to play at 60× speed, drag the time slider or tap a stop. The marker interpolates straight lines between stops using reported times where available and scheduled times for gaps. The list shows both times and labels missing reports.
- **Dygnsöversikt** starts with **Alla linjer**. Choose a line to narrow the results. **Medianförsening** and **Maxförsening** select the value used for the map and ranking. Search for a station or tap a marker to see both measures. Blue means early, green means under a minute late, orange means one to under five minutes late, red means at least five minutes late and gray means no reports.
- Delay is reported departure minus scheduled departure in seconds. A negative value means early. The count compares reports with departures due so far, excluding drop-off-only stops. Missing reports never count as zero. Nearby platforms with the same name are grouped. Distant namesakes keep separate stop IDs.

## Build and test

Use Linux with the architecture and libc of the app container, Python 3.12, Rust stable, Node.js 22, npm and unzip. Run from this repository.

```sh
python -m pip install maturin pytest gtfs-realtime-bindings requests PyMySQL polars
bash build.sh
cargo test --locked
node --check app/static/map.js
node --test tests/*.test.js
PYTHONPATH=app python -m pytest -q
```

The build produces a PyO3 extension in `app/event_engine.so` and places locked JavaScript dependencies and their licenses in `app/static/vendor/`. Both directories of build outputs are excluded from Git. Rebuild before deploying to a new platform.

## Deploy

Use the Hopsworks SDK matching the cluster with Apps, Feature Store and Model Registry support, plus `huggingface_hub`. Configure `hopsworks.login()` for a dedicated project and deployment identity. This app uses the Hopsworks 5.3 development APIs including app database access and the workload LLM client.

1. Select the project's default chat model in Hopsworks. The optional CPU setup below is for a project with an empty gateway.
2. For the live timetable and departure predictions, create two private secrets for the app owner. Use separate [GTFS Sweden 3](https://www.trafiklab.se/api/gtfs-datasets/gtfs-sweden/) keys named `TRAFIKLAB_GTFS_STATIC_KEY` and `TRAFIKLAB_GTFS_RT_KEY`. Use a fresh, dedicated quota. Never put keys in the application folder. Rotate credentials previously committed to repository history.
3. For live GPS and the archive including commuter trains, configure the app owner's private [GTFS Regional](https://www.trafiklab.se/api/gtfs-datasets/gtfs-regional/) keys as `TRAFIKLAB_REGIONAL_STATIC_KEY` and `TRAFIKLAB_REGIONAL_RT_KEY` before startup. Each dataset uses its own schedule and trip identifiers.
4. Run `python deploy.py` from outside the running app. This registers [Whisper small](https://huggingface.co/Systran/faster-whisper-small) as `transitmap_whisper_small` version 1, creates the `transitmap` environment from `python-app-pipeline` on first use, uploads the app to `Resources/transitmap` and starts or redeploys a private custom app. Update an existing environment separately if `app-requirements.txt` changes.
5. Open the app URL with a trailing slash. Check `health` relative to the app URL for `ready: true`, then `api/map` for `feed`, `timetable`, `live`, `positions` and `updates`. Initial import takes longer than subsequent restarts. The first recording loads the pinned model from the registry.

Without both Sweden 3 keys, the live map uses [GTFS Sverige 2](https://www.trafiklab.se/api/gtfs-datasets/gtfs-sverige-2/) and [SL Transport](https://www.trafiklab.se/api/other-apis/sl/transport/) for stop observations and predictions. It checks for Sweden 3 secrets every 15 minutes. A valid saved timetable stays available when refresh fails.

### Optional CPU model

On the CPU-only Proxmox installation the dedicated `transitmap` namespace uses a project-local KServe runtime. The manifest overrides the vLLM runtime selection in this namespace and serves only `transitintent`. Use a dedicated namespace. Skip this section on a project with an existing chat provider.

```sh
KUBECONFIG=/path/to/cluster-config kubectl create -f cpu-runtime.yaml
python setup_intent.py
```

This imports [Qwen2.5 1.5B Instruct](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct), starts a single `transitintent` deployment and sets it as the project default. It runs separately from the Python app. The runtime uses Transformers on CPU in the Hopsworks vLLM image. It implements model discovery and non-streaming chat completions for short questions. One request can run at a time. The app falls back to local parsing when the model is busy.

## Storage and request budget

One always-on app worker serves the UI, snapshots, voice and departures. It refreshes `sl_timetable` version 1, an offline Delta feature group keyed by service date, trip ID and stop sequence. Each refresh includes yesterday through two days ahead, Stockholm time. The app reads Delta on startup and checks for a new daily timetable after 06:00. Each static source is limited to one attempt per 23 hours.

The Rust engine keeps the latest complete snapshots in memory. Vehicle observations expire after 300 seconds and trip updates after 420 seconds. Browsers refresh every five seconds. All viewers share one poller targeting five seconds for GPS and 30 seconds for Sweden 3 departure predictions. GPS polling stops 12 seconds after the last live map request. Replay reads the archive independently.

The Hopsworks app table `feed_budget` serializes reservations before requests. The Sweden 3 budget has a capacity of 1,000 reads and replenishes one read per 96 seconds, at most 28,900 reads in 31 days. This includes failed attempts and SL requests. Repeated queries share cached SL departures for 45 seconds. With sustained use the poller slows down. Redeploy the existing app to preserve counters. Deleting its database or reusing its keys in another process invalidates the quota guarantee.

The offline Delta group `sl_departures` version 2 stores GTFS Regional schedules and reported departures by service date, trip ID and stop sequence. Each new service day is retained. The Regional key covers both vehicle positions and background trip updates. The app allows one archive request every 180 seconds and a GPS burst of 1,500 requests that replenishes one request every 210 seconds. Together these stay below 30,000 Regional requests in 31 days. With continuous viewing, the app slows GPS requests when the burst runs out. The Regional timetable is downloaded when a service day is missing, at most twice per day. It upserts changes to `actual` and `delay_seconds`. Reported times require a past departure with explicitly zero uncertainty. A missing, skipped or cancelled event contributes no delay sample. Polling can miss events and unflushed reports can be lost on restart. The UI shows coverage for each journey and station.

Without both Regional keys, Sweden 3 provides GPS and the fallback archive in version 1 and polls trip updates every 180 seconds while idle. The app reads only the archive version corresponding to its configured feed.
