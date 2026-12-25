# MAVLink DVL & Sensor Health

A Foxglove Studio extension panel for DVL bottom-lock, altitude, seabed clearance profile, velocity quality, and GNSS/RTK sensor health telemetry.

## Topics

- **DVL Status (`<prefix>/dvl/status`, `std_msgs/msg/String`)**: JSON payload with `{ locked, altitude_m, vx_mps, vy_mps, vz_mps, confidence_pct, age_s, updates }` (optional `seabed_slope_deg` / `slope_deg`).
- **GNSS (`<prefix>/mav/global_position`, `sensor_msgs/msg/NavSatFix`)**: Fix status, latitude, longitude, altitude, and horizontal position covariance (`position_covariance`).
- **Diagnostics (`/diagnostics`, `diagnostic_msgs/msg/DiagnosticArray`)**: Key-value pairs of the selected vehicle's status for `gps_fix` (or `fix_type` / `rtk_status`), `satellites` (or `satellites_visible` / `num_sat`), and optional `hdop`.

When `prefix` is empty, the panel auto-detects the vehicle prefix from the first available `*/dvl/status` or `*/odometry` topic.

## Panel Settings

| Setting | Description | Default |
| --- | --- | --- |
| **Prefix** | Vehicle namespace prefix | Auto-detect from `*/dvl/status` or `*/odometry` |
| **DVL Status Topic** | Override DVL JSON status topic | `<prefix>/dvl/status` |
| **GPS Topic** | Override `NavSatFix` topic | `<prefix>/mav/global_position` |
| **Diagnostics Topic** | Override `DiagnosticArray` topic | `/diagnostics` |

## Build & Package

```sh
npm install
npm run build
npm run package
```

To install directly into a local Foxglove Studio desktop installation:

```sh
npm run local-install
```
