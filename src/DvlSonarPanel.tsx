import {
  Immutable,
  MessageEvent,
  PanelExtensionContext,
  SettingsTreeAction,
  Topic,
} from "@foxglove/extension";
import {
  CSSProperties,
  ReactElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { createRoot } from "react-dom/client";

interface PanelConfig {
  prefix: string;
  dvlTopic: string;
  gpsTopic: string;
  diagnosticsTopic: string;
}

interface DvlStatus {
  locked: boolean;
  altitudeM: number | null;
  vxMps: number;
  vyMps: number;
  vzMps: number;
  confidencePct: number | null;
  ageS: number;
  updates: number;
  slopeDeg: number | null;
}

interface AltitudeSample {
  altitudeM: number;
  locked: boolean;
}

interface NavSatFixData {
  status: number;
  latitude: number;
  longitude: number;
  altitude: number;
  horizontalStdM: number | null;
  hdopEst: number | null;
}

interface DiagnosticsGnssData {
  gpsFix: string | null;
  satellites: number | null;
  hdop: number | null;
}

interface StringMsg {
  data?: unknown;
}

interface NavSatFixMsg {
  status?: { status?: unknown };
  latitude?: unknown;
  longitude?: unknown;
  altitude?: unknown;
  position_covariance?: ArrayLike<number>;
  position_covariance_type?: unknown;
}

interface DiagnosticKeyValue {
  key?: unknown;
  value?: unknown;
}

interface DiagnosticStatusMsg {
  name?: unknown;
  message?: unknown;
  level?: unknown;
  values?: readonly DiagnosticKeyValue[];
}

interface DiagnosticArrayMsg {
  status?: readonly DiagnosticStatusMsg[];
}

const DEFAULT_CONFIG: PanelConfig = {
  prefix: "",
  dvlTopic: "",
  gpsTopic: "",
  diagnosticsTopic: "/diagnostics",
};

const MAX_ALTITUDE_HISTORY = 24;
const DEFAULT_GPS_URE_M = 1.5;

const COLOR_BG = "#121217";
const COLOR_SURFACE = "#1b1b22";
const COLOR_BORDER = "#2d2d36";
const COLOR_TRACK = "#23232c";
const COLOR_TEXT = "#e4e4e7";
const COLOR_MUTED = "#8e8e98";
const COLOR_OK = "#4caf50";
const COLOR_WARN = "#d4944c";
const COLOR_ERR = "#d9534f";
const COLOR_NO_DATA = "#6b6b76";
const COLOR_ACCENT = "#5b9bd5";
const COLOR_SEABED_FILL = "#19222c";

const FONT_SANS = "system-ui, -apple-system, sans-serif";
const FONT_MONO = "ui-monospace, monospace";

function rosName(name: string): string {
  return name.replace(/[^A-Za-z0-9_]/g, "_");
}

function normalizePrefix(raw: string): string {
  const trimmed = raw.trim().replace(/[^A-Za-z0-9_/]/g, "_");
  if (trimmed.length === 0 || trimmed === "/") {
    return "";
  }
  const withLead = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLead.replace(/\/+$/, "");
}

function parseInitialConfig(initialState: unknown): PanelConfig {
  if (typeof initialState !== "object" || initialState == undefined) {
    return { ...DEFAULT_CONFIG };
  }
  const raw = initialState as Record<string, unknown>;
  return {
    prefix: typeof raw.prefix === "string" ? raw.prefix : "",
    dvlTopic: typeof raw.dvlTopic === "string" ? raw.dvlTopic : "",
    gpsTopic: typeof raw.gpsTopic === "string" ? raw.gpsTopic : "",
    diagnosticsTopic:
      typeof raw.diagnosticsTopic === "string" ? raw.diagnosticsTopic : "/diagnostics",
  };
}

function detectPrefix(topics: Immutable<Topic[]> | undefined): string {
  if (!topics || topics.length === 0) {
    return "";
  }
  const dvlMatch = topics.find((t) => t.name.endsWith("/dvl/status"));
  if (dvlMatch) {
    return dvlMatch.name.slice(0, -"/dvl/status".length);
  }
  const odomMatch = topics.find((t) => t.name.endsWith("/odometry"));
  if (odomMatch) {
    return odomMatch.name.slice(0, -"/odometry".length);
  }
  return "";
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function parseDvlStatus(msg: StringMsg): DvlStatus | null {
  if (typeof msg.data !== "string" || msg.data.trim().length === 0) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(msg.data);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed == undefined) {
    return null;
  }
  const raw = parsed as Record<string, unknown>;
  const locked = Boolean(raw.locked);
  const altitudeM = toFiniteNumber(raw.altitude_m);
  const vxMps = toFiniteNumber(raw.vx_mps) ?? 0;
  const vyMps = toFiniteNumber(raw.vy_mps) ?? 0;
  const vzMps = toFiniteNumber(raw.vz_mps) ?? 0;
  const confidencePct = toFiniteNumber(raw.confidence_pct);
  const ageS = toFiniteNumber(raw.age_s) ?? 0;
  const updates = toFiniteNumber(raw.updates) ?? 0;
  const slopeDeg = toFiniteNumber(raw.seabed_slope_deg) ?? toFiniteNumber(raw.slope_deg);

  return {
    locked,
    altitudeM,
    vxMps,
    vyMps,
    vzMps,
    confidencePct,
    ageS,
    updates,
    slopeDeg,
  };
}

function parseNavSatFix(msg: NavSatFixMsg): NavSatFixData | null {
  const latitude = toFiniteNumber(msg.latitude);
  const longitude = toFiniteNumber(msg.longitude);
  const altitude = toFiniteNumber(msg.altitude);
  if (latitude == undefined || longitude == undefined || altitude == undefined) {
    return null;
  }
  const statusVal = toFiniteNumber(msg.status?.status) ?? -1;
  const cov = msg.position_covariance;
  let horizontalStdM: number | null = null;
  let hdopEst: number | null = null;

  if (cov != undefined && cov.length >= 5) {
    const varE = Number(cov[0]);
    const varN = Number(cov[4]);
    if (Number.isFinite(varE) && Number.isFinite(varN) && varE >= 0 && varN >= 0) {
      const hVar = varE + varN;
      if (hVar > 0) {
        horizontalStdM = Math.sqrt(hVar);
        hdopEst = horizontalStdM / DEFAULT_GPS_URE_M;
      }
    }
  }

  return {
    status: statusVal,
    latitude,
    longitude,
    altitude,
    horizontalStdM,
    hdopEst,
  };
}

function parseDiagnosticsGnss(
  msg: DiagnosticArrayMsg,
  vehicleName: string,
): DiagnosticsGnssData | null {
  const all: readonly DiagnosticStatusMsg[] = Array.isArray(msg.status) ? msg.status : [];
  const statuses =
    vehicleName.length > 0
      ? all.filter((entry) => typeof entry.name === "string" && rosName(entry.name) === vehicleName)
      : all.length === 1
        ? all
        : [];
  if (statuses.length === 0) {
    return null;
  }
  let gpsFix: string | null = null;
  let satellites: number | null = null;
  let hdop: number | null = null;

  for (const entry of statuses) {
    const values: readonly DiagnosticKeyValue[] = Array.isArray(entry.values) ? entry.values : [];
    for (const kv of values) {
      if (typeof kv.key !== "string" || typeof kv.value !== "string") {
        continue;
      }
      const key = kv.key.trim().toLowerCase();
      const val = kv.value.trim();
      if (val.length === 0) {
        continue;
      }
      if (key === "gps_fix" || key === "fix_type" || key === "rtk_status") {
        gpsFix = val;
      } else if (
        key === "satellites" ||
        key === "satellites_visible" ||
        key === "num_sat" ||
        key === "sats"
      ) {
        const parsed = toFiniteNumber(val);
        if (parsed != undefined) {
          satellites = Math.round(parsed);
        }
      } else if (key === "hdop" || key === "gps_hdop") {
        const parsed = toFiniteNumber(val);
        if (parsed != undefined) {
          hdop = parsed;
        }
      }
    }
  }

  if (gpsFix == undefined && satellites == undefined && hdop == undefined) {
    return null;
  }
  return { gpsFix, satellites, hdop };
}

function formatSigned(value: number, digits = 2): string {
  const fixed = value.toFixed(digits);
  return value >= 0 ? `+${fixed}` : fixed;
}

function formatNavSatStatus(status: number): string {
  switch (status) {
    case 2:
      return "RTK / GBAS";
    case 1:
      return "SBAS";
    case 0:
      return "3D FIX";
    default:
      return "NO FIX";
  }
}

function gnssStatusColor(fixLabel: string | null, navStatus: number | null): string {
  if (fixLabel == undefined && navStatus == undefined) {
    return COLOR_NO_DATA;
  }
  if (fixLabel != undefined) {
    const upper = fixLabel.toUpperCase();
    if (upper.includes("NO") || upper === "0" || upper === "NONE") {
      return COLOR_ERR;
    }
    if (upper.includes("RTK") || upper.includes("GBAS") || upper.includes("3D") || upper.includes("FIX")) {
      return COLOR_OK;
    }
    return COLOR_WARN;
  }
  if (navStatus != undefined) {
    if (navStatus >= 1) {
      return COLOR_OK;
    }
    if (navStatus === 0) {
      return COLOR_OK;
    }
    return COLOR_ERR;
  }
  return COLOR_NO_DATA;
}

function confidenceColor(pct: number | null, state: { locked: boolean }): string {
  if (!state.locked || pct == undefined) {
    return COLOR_NO_DATA;
  }
  if (pct >= 70) {
    return COLOR_OK;
  }
  if (pct >= 40) {
    return COLOR_WARN;
  }
  return COLOR_ERR;
}

function estimateSlopeFromHistory(samples: readonly AltitudeSample[], horizSpeedMps: number): number | null {
  if (samples.length < 2) {
    return null;
  }
  const prev = samples[samples.length - 2];
  const curr = samples[samples.length - 1];
  if (!prev || !curr || !prev.locked || !curr.locked) {
    return null;
  }
  const dAlt = curr.altitudeM - prev.altitudeM;
  if (Math.abs(dAlt) < 1e-4) {
    return 0;
  }
  const stepDist = Math.max(0.25, horizSpeedMps * 0.5);
  return (Math.atan2(dAlt, stepDist) * 180) / Math.PI;
}

function SeabedProfileSvg({
  samples,
  locked,
  altitudeM,
  slopeDeg,
}: {
  samples: readonly AltitudeSample[];
  locked: boolean;
  altitudeM: number | null;
  slopeDeg: number | null;
}): ReactElement {
  const width = 280;
  const height = 68;
  const padTop = 14;
  const padBottom = 8;
  const padLeft = 8;
  const padRight = 56;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const validAlts = samples.map((s) => s.altitudeM).filter((v) => v >= 0);
  const maxAlt = Math.max(5, ...validAlts, altitudeM ?? 0) * 1.15;

  const yForAlt = (alt: number): number => {
    const clamped = Math.max(0, Math.min(maxAlt, alt));
    return padTop + (clamped / maxAlt) * plotH;
  };

  const points: string[] = [];
  if (samples.length > 0) {
    const count = samples.length;
    const denom = Math.max(1, MAX_ALTITUDE_HISTORY - 1);
    const startIdx = MAX_ALTITUDE_HISTORY - count;
    for (let i = 0; i < count; i++) {
      const sample = samples[i];
      if (!sample) {
        continue;
      }
      const x = padLeft + ((startIdx + i) / denom) * plotW;
      const y = yForAlt(sample.altitudeM);
      points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
  }

  const firstX = points[0]?.split(",")[0];
  const lastX = points[points.length - 1]?.split(",")[0];
  const areaPoints =
    firstX != undefined && lastX != undefined
      ? `${firstX},${height - padBottom} ${points.join(" ")} ${lastX},${height - padBottom}`
      : "";

  const vehicleX = padLeft + plotW;
  const vehicleY = padTop;
  const seabedY = altitudeM != undefined ? yForAlt(altitudeM) : height - padBottom;
  const beamColor = locked ? "#3c546e" : "#2d2d36";

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      style={{
        width: "100%",
        height: 68,
        display: "block",
        backgroundColor: COLOR_BG,
        border: `1px solid ${COLOR_BORDER}`,
        borderRadius: 3,
      }}
    >
      <line
        x1={padLeft}
        y1={padTop + plotH * 0.5}
        x2={padLeft + plotW}
        y2={padTop + plotH * 0.5}
        stroke="#1e1e26"
        strokeWidth={1}
        strokeDasharray="2 3"
      />
      <line
        x1={padLeft}
        y1={height - padBottom}
        x2={padLeft + plotW}
        y2={height - padBottom}
        stroke={COLOR_BORDER}
        strokeWidth={1}
      />

      {areaPoints.length > 0 && <polygon points={areaPoints} fill={COLOR_SEABED_FILL} />}
      {points.length > 1 && (
        <polyline
          points={points.join(" ")}
          fill="none"
          stroke={locked ? COLOR_ACCENT : COLOR_NO_DATA}
          strokeWidth={1.5}
        />
      )}

      <line
        x1={vehicleX}
        y1={vehicleY + 3}
        x2={vehicleX - 14}
        y2={seabedY}
        stroke={beamColor}
        strokeWidth={1}
      />
      <line
        x1={vehicleX}
        y1={vehicleY + 3}
        x2={vehicleX - 5}
        y2={seabedY}
        stroke={beamColor}
        strokeWidth={1}
      />
      <line
        x1={vehicleX}
        y1={vehicleY + 3}
        x2={vehicleX}
        y2={seabedY}
        stroke={locked ? COLOR_OK : COLOR_NO_DATA}
        strokeWidth={1}
        strokeDasharray="2 2"
      />

      <rect
        x={vehicleX - 8}
        y={vehicleY - 3}
        width={14}
        height={5}
        rx={1}
        fill={locked ? COLOR_ACCENT : COLOR_NO_DATA}
      />

      <text
        x={width - 6}
        y={padTop + 4}
        textAnchor="end"
        fill={COLOR_MUTED}
        fontSize={9}
        fontFamily={FONT_SANS}
      >
        CLEARANCE
      </text>
      <text
        x={width - 6}
        y={padTop + 19}
        textAnchor="end"
        fill={COLOR_TEXT}
        fontSize={11}
        fontFamily={FONT_MONO}
      >
        {altitudeM != undefined ? `${altitudeM.toFixed(2)}m` : "--"}
      </text>
      <text
        x={width - 6}
        y={padTop + 34}
        textAnchor="end"
        fill={COLOR_MUTED}
        fontSize={9}
        fontFamily={FONT_SANS}
      >
        SLOPE
      </text>
      <text
        x={width - 6}
        y={padTop + 47}
        textAnchor="end"
        fill={COLOR_TEXT}
        fontSize={10}
        fontFamily={FONT_MONO}
      >
        {slopeDeg != undefined ? `${formatSigned(slopeDeg, 1)}°` : "--"}
      </text>
    </svg>
  );
}

function DvlSonarPanel({ context }: { context: PanelExtensionContext }): ReactElement {
  const [config, setConfig] = useState<PanelConfig>(() => parseInitialConfig(context.initialState));
  const [topics, setTopics] = useState<Immutable<Topic[]> | undefined>();
  const [dvlStatus, setDvlStatus] = useState<DvlStatus | null>(null);
  const [altHistory, setAltHistory] = useState<AltitudeSample[]>([]);
  const [navSat, setNavSat] = useState<NavSatFixData | null>(null);
  const [diagGnss, setDiagGnss] = useState<DiagnosticsGnssData | null>(null);
  const [renderDone, setRenderDone] = useState<(() => void) | undefined>();

  const autoPrefix = useMemo(() => detectPrefix(topics), [topics]);
  const effectivePrefix = useMemo(() => {
    const manual = normalizePrefix(config.prefix);
    return manual.length > 0 ? manual : autoPrefix;
  }, [config.prefix, autoPrefix]);

  const resolvedDvlTopic = useMemo(() => {
    const manual = config.dvlTopic.trim();
    if (manual.length > 0) {
      return manual;
    }
    return effectivePrefix.length > 0 ? `${effectivePrefix}/dvl/status` : "/dvl/status";
  }, [config.dvlTopic, effectivePrefix]);

  const resolvedGpsTopic = useMemo(() => {
    const manual = config.gpsTopic.trim();
    if (manual.length > 0) {
      return manual;
    }
    return effectivePrefix.length > 0
      ? `${effectivePrefix}/mav/global_position`
      : "/mav/global_position";
  }, [config.gpsTopic, effectivePrefix]);

  const resolvedDiagnosticsTopic = useMemo(() => {
    const manual = config.diagnosticsTopic.trim();
    return manual.length > 0 ? manual : "/diagnostics";
  }, [config.diagnosticsTopic]);

  const handleSettingsAction = useCallback(
    (action: SettingsTreeAction) => {
      if (action.action !== "update") {
        return;
      }
      const { path, value } = action.payload;
      if (path[0] !== "general" || typeof path[1] !== "string") {
        return;
      }
      const field = path[1];
      const strVal = typeof value === "string" ? value : "";
      setConfig((prev) => {
        const next: PanelConfig = { ...prev };
        if (field === "prefix") {
          next.prefix = strVal;
        } else if (field === "dvlTopic") {
          next.dvlTopic = strVal;
        } else if (field === "gpsTopic") {
          next.gpsTopic = strVal;
        } else if (field === "diagnosticsTopic") {
          next.diagnosticsTopic = strVal;
        }
        context.saveState(next);
        return next;
      });
    },
    [context],
  );

  useEffect(() => {
    context.updatePanelSettingsEditor({
      actionHandler: handleSettingsAction,
      nodes: {
        general: {
          label: "Topics & Vehicle",
          fields: {
            prefix: {
              label: "Prefix",
              input: "string",
              value: config.prefix,
              placeholder: autoPrefix.length > 0 ? autoPrefix : "/rov0",
            },
            dvlTopic: {
              label: "DVL Status Topic",
              input: "string",
              value: config.dvlTopic,
              placeholder: resolvedDvlTopic,
            },
            gpsTopic: {
              label: "GPS Topic",
              input: "string",
              value: config.gpsTopic,
              placeholder: resolvedGpsTopic,
            },
            diagnosticsTopic: {
              label: "Diagnostics Topic",
              input: "string",
              value: config.diagnosticsTopic,
              placeholder: "/diagnostics",
            },
          },
        },
      },
    });
  }, [
    context,
    handleSettingsAction,
    config,
    autoPrefix,
    resolvedDvlTopic,
    resolvedGpsTopic,
  ]);

  useLayoutEffect(() => {
    context.watch("topics");
    context.watch("currentFrame");

    context.onRender = (renderState, done) => {
      setRenderDone(() => done);
      setTopics(renderState.topics);

      if (renderState.currentFrame && renderState.currentFrame.length > 0) {
        let latestDvl: DvlStatus | null = null;
        let latestNavSat: NavSatFixData | null = null;

        for (const msgEvent of renderState.currentFrame as readonly MessageEvent[]) {
          if (msgEvent.topic === resolvedDvlTopic) {
            const parsed = parseDvlStatus(msgEvent.message as StringMsg);
            if (parsed != undefined) {
              latestDvl = parsed;
            }
          } else if (msgEvent.topic === resolvedGpsTopic) {
            const parsed = parseNavSatFix(msgEvent.message as NavSatFixMsg);
            if (parsed != undefined) {
              latestNavSat = parsed;
            }
          } else if (msgEvent.topic === resolvedDiagnosticsTopic) {
            setDiagGnss(
              parseDiagnosticsGnss(
                msgEvent.message as DiagnosticArrayMsg,
                rosName(effectivePrefix.replace(/^\/+/, "")),
              ),
            );
          }
        }

        if (latestDvl != undefined) {
          const captured = latestDvl;
          setDvlStatus(captured);
          if (captured.altitudeM != undefined) {
            const alt = captured.altitudeM;
            setAltHistory((prev) => {
              const next = [...prev, { altitudeM: alt, locked: captured.locked }];
              return next.length > MAX_ALTITUDE_HISTORY
                ? next.slice(next.length - MAX_ALTITUDE_HISTORY)
                : next;
            });
          }
        }
        if (latestNavSat != undefined) {
          setNavSat(latestNavSat);
        }
      }
    };
  }, [context, effectivePrefix, resolvedDvlTopic, resolvedGpsTopic, resolvedDiagnosticsTopic]);

  useEffect(() => {
    const subs = Array.from(
      new Set([resolvedDvlTopic, resolvedGpsTopic, resolvedDiagnosticsTopic].filter((t) => t.length > 0)),
    ).map((topic) => ({ topic }));
    context.subscribe(subs);
  }, [context, resolvedDvlTopic, resolvedGpsTopic, resolvedDiagnosticsTopic]);

  useEffect(() => {
    setDvlStatus(null);
    setAltHistory([]);
  }, [resolvedDvlTopic]);

  useEffect(() => {
    setNavSat(null);
  }, [resolvedGpsTopic]);

  useEffect(() => {
    setDiagGnss(null);
  }, [effectivePrefix, resolvedDiagnosticsTopic]);

  useEffect(() => {
    renderDone?.();
  }, [renderDone]);

  const dvlDotColor =
    dvlStatus == undefined ? COLOR_NO_DATA : dvlStatus.locked ? COLOR_OK : COLOR_ERR;
  const dvlStatusLabel =
    dvlStatus == undefined ? "NO DATA" : dvlStatus.locked ? "LOCKED" : "NO LOCK";

  const horizSpeedMps =
    dvlStatus != undefined ? Math.hypot(dvlStatus.vxMps, dvlStatus.vyMps) : 0;
  const speedNormMps =
    dvlStatus != undefined ? Math.hypot(dvlStatus.vxMps, dvlStatus.vyMps, dvlStatus.vzMps) : null;
  const effectiveSlopeDeg =
    dvlStatus?.slopeDeg ?? estimateSlopeFromHistory(altHistory, horizSpeedMps);

  const confPct =
    dvlStatus?.confidencePct != undefined
      ? Math.max(0, Math.min(100, dvlStatus.confidencePct))
      : null;
  const confBarColor = confidenceColor(confPct, { locked: dvlStatus?.locked ?? false });

  const gnssFixLabel =
    diagGnss?.gpsFix ?? (navSat != undefined ? formatNavSatStatus(navSat.status) : null);
  const gnssDotColor = gnssStatusColor(diagGnss?.gpsFix ?? null, navSat?.status ?? null);
  const effectiveHdop = diagGnss?.hdop ?? navSat?.hdopEst ?? null;

  const rootStyle: CSSProperties = {
    height: "100%",
    width: "100%",
    boxSizing: "border-box",
    backgroundColor: COLOR_BG,
    color: COLOR_TEXT,
    fontFamily: FONT_SANS,
    display: "flex",
    flexDirection: "column",
    gap: 8,
    padding: 8,
    overflowY: "auto",
  };

  const cardStyle: CSSProperties = {
    backgroundColor: COLOR_SURFACE,
    border: `1px solid ${COLOR_BORDER}`,
    borderRadius: 3,
    padding: 8,
    display: "flex",
    flexDirection: "column",
    gap: 8,
  };

  const labelStyle: CSSProperties = {
    fontSize: 10,
    fontWeight: 500,
    color: COLOR_MUTED,
    letterSpacing: "0.03em",
    textTransform: "uppercase",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  };

  const valueStyle: CSSProperties = {
    fontFamily: FONT_MONO,
    fontVariantNumeric: "tabular-nums",
    fontSize: 12,
    color: COLOR_TEXT,
    whiteSpace: "nowrap",
  };

  const ellipsisStyle: CSSProperties = {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  };

  return (
    <div style={rootStyle}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          flexWrap: "nowrap",
          gap: 8,
          backgroundColor: COLOR_SURFACE,
          border: `1px solid ${COLOR_BORDER}`,
          borderRadius: 3,
          padding: "5px 8px",
          minHeight: 28,
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            width: 82,
            flexShrink: 0,
          }}
        >
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: "50%",
              backgroundColor: dvlDotColor,
              flexShrink: 0,
            }}
          />
          <span
            style={{
              ...valueStyle,
              fontSize: 11,
              fontWeight: 600,
              color: dvlDotColor,
              ...ellipsisStyle,
            }}
          >
            {dvlStatusLabel}
          </span>
        </div>

        <div
          title={resolvedDvlTopic}
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 11,
            color: COLOR_MUTED,
            fontFamily: FONT_MONO,
            ...ellipsisStyle,
          }}
        >
          {effectivePrefix.length > 0 ? effectivePrefix : resolvedDvlTopic}
        </div>

        <div
          style={{
            width: 58,
            flexShrink: 0,
            textAlign: "right",
            ...valueStyle,
            fontSize: 11,
            color: COLOR_MUTED,
            ...ellipsisStyle,
          }}
          title="Last DVL message age"
        >
          {dvlStatus != undefined ? `${dvlStatus.ageS.toFixed(1)}s` : "--"}
        </div>

        <div
          style={{
            width: 56,
            flexShrink: 0,
            textAlign: "right",
            ...valueStyle,
            fontSize: 11,
            color: COLOR_MUTED,
            ...ellipsisStyle,
          }}
          title="DVL update count"
        >
          {dvlStatus != undefined ? `#${Math.round(dvlStatus.updates)}` : "#--"}
        </div>
      </div>

      <div style={cardStyle}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "nowrap",
            gap: 8,
          }}
        >
          <span style={{ ...labelStyle, fontSize: 11, color: COLOR_TEXT }}>DVL Bottom-Lock</span>
          <span style={{ ...labelStyle, fontFamily: FONT_MONO, textTransform: "none" }}>
            {speedNormMps != undefined ? `|V| ${speedNormMps.toFixed(2)} m/s` : "|V| --"}
          </span>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
            gap: 6,
          }}
        >
          <div
            style={{
              backgroundColor: COLOR_BG,
              border: `1px solid ${COLOR_BORDER}`,
              borderRadius: 3,
              padding: "5px 6px",
            }}
          >
            <div style={labelStyle}>Altitude</div>
            <div style={{ ...valueStyle, marginTop: 2 }}>
              {dvlStatus?.altitudeM != undefined ? `${dvlStatus.altitudeM.toFixed(2)} m` : "--"}
            </div>
          </div>

          <div
            style={{
              backgroundColor: COLOR_BG,
              border: `1px solid ${COLOR_BORDER}`,
              borderRadius: 3,
              padding: "5px 6px",
            }}
          >
            <div style={labelStyle}>Vx (m/s)</div>
            <div style={{ ...valueStyle, marginTop: 2 }}>
              {dvlStatus != undefined ? formatSigned(dvlStatus.vxMps) : "--"}
            </div>
          </div>

          <div
            style={{
              backgroundColor: COLOR_BG,
              border: `1px solid ${COLOR_BORDER}`,
              borderRadius: 3,
              padding: "5px 6px",
            }}
          >
            <div style={labelStyle}>Vy (m/s)</div>
            <div style={{ ...valueStyle, marginTop: 2 }}>
              {dvlStatus != undefined ? formatSigned(dvlStatus.vyMps) : "--"}
            </div>
          </div>

          <div
            style={{
              backgroundColor: COLOR_BG,
              border: `1px solid ${COLOR_BORDER}`,
              borderRadius: 3,
              padding: "5px 6px",
            }}
          >
            <div style={labelStyle}>Vz (m/s)</div>
            <div style={{ ...valueStyle, marginTop: 2 }}>
              {dvlStatus != undefined ? formatSigned(dvlStatus.vzMps) : "--"}
            </div>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <span style={labelStyle}>Velocity Confidence</span>
            <span style={{ ...valueStyle, fontSize: 11 }}>
              {confPct != undefined ? `${confPct.toFixed(0)}%` : "--"}
            </span>
          </div>
          <div
            style={{
              width: "100%",
              height: 6,
              backgroundColor: COLOR_TRACK,
              borderRadius: 3,
              overflow: "hidden",
            }}
          >
            <div
              style={{
                width: `${confPct ?? 0}%`,
                height: "100%",
                backgroundColor: confBarColor,
              }}
            />
          </div>
        </div>

        <SeabedProfileSvg
          samples={altHistory}
          locked={dvlStatus?.locked ?? false}
          altitudeM={dvlStatus?.altitudeM ?? null}
          slopeDeg={effectiveSlopeDeg}
        />
      </div>

      <div style={cardStyle}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "nowrap",
            gap: 8,
          }}
        >
          <span style={{ ...labelStyle, fontSize: 11, color: COLOR_TEXT }}>GNSS / RTK Health</span>
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                backgroundColor: gnssDotColor,
                flexShrink: 0,
              }}
            />
            <span
              style={{
                ...valueStyle,
                fontSize: 11,
                color: gnssDotColor,
                ...ellipsisStyle,
              }}
            >
              {gnssFixLabel ?? "NO DATA"}
            </span>
          </div>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
            gap: 6,
          }}
        >
          <div
            style={{
              backgroundColor: COLOR_BG,
              border: `1px solid ${COLOR_BORDER}`,
              borderRadius: 3,
              padding: "5px 6px",
            }}
          >
            <div style={labelStyle}>Satellites</div>
            <div style={{ ...valueStyle, marginTop: 2 }}>
              {diagGnss?.satellites != undefined ? `${diagGnss.satellites}` : "--"}
            </div>
          </div>

          <div
            style={{
              backgroundColor: COLOR_BG,
              border: `1px solid ${COLOR_BORDER}`,
              borderRadius: 3,
              padding: "5px 6px",
            }}
          >
            <div style={labelStyle}>HDOP Est.</div>
            <div style={{ ...valueStyle, marginTop: 2 }}>
              {effectiveHdop != undefined ? effectiveHdop.toFixed(2) : "--"}
            </div>
          </div>

          <div
            style={{
              backgroundColor: COLOR_BG,
              border: `1px solid ${COLOR_BORDER}`,
              borderRadius: 3,
              padding: "5px 6px",
            }}
          >
            <div style={labelStyle}>Cov σxy</div>
            <div style={{ ...valueStyle, marginTop: 2 }}>
              {navSat?.horizontalStdM != undefined ? `${navSat.horizontalStdM.toFixed(2)} m` : "--"}
            </div>
          </div>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
            gap: 6,
          }}
        >
          <div
            style={{
              backgroundColor: COLOR_BG,
              border: `1px solid ${COLOR_BORDER}`,
              borderRadius: 3,
              padding: "5px 6px",
            }}
          >
            <div style={labelStyle}>Latitude</div>
            <div style={{ ...valueStyle, fontSize: 11, marginTop: 2 }}>
              {navSat != undefined ? `${navSat.latitude.toFixed(6)}°` : "--"}
            </div>
          </div>

          <div
            style={{
              backgroundColor: COLOR_BG,
              border: `1px solid ${COLOR_BORDER}`,
              borderRadius: 3,
              padding: "5px 6px",
            }}
          >
            <div style={labelStyle}>Longitude</div>
            <div style={{ ...valueStyle, fontSize: 11, marginTop: 2 }}>
              {navSat != undefined ? `${navSat.longitude.toFixed(6)}°` : "--"}
            </div>
          </div>

          <div
            style={{
              backgroundColor: COLOR_BG,
              border: `1px solid ${COLOR_BORDER}`,
              borderRadius: 3,
              padding: "5px 6px",
            }}
          >
            <div style={labelStyle}>GNSS Alt</div>
            <div style={{ ...valueStyle, fontSize: 11, marginTop: 2 }}>
              {navSat != undefined ? `${navSat.altitude.toFixed(2)} m` : "--"}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function initDvlSonarPanel(context: PanelExtensionContext): () => void {
  const root = createRoot(context.panelElement);
  root.render(<DvlSonarPanel context={context} />);
  return () => {
    root.unmount();
  };
}
