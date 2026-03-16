import React, { useEffect, useMemo, useState } from 'react';
import {
  SafeAreaView,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Alert,
  Dimensions,
} from 'react-native';
import Svg, { Line, Circle, Text as SvgText, Rect, Polyline } from 'react-native-svg';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';

type EntityType = 'LINE' | 'CIRCLE' | 'TEXT' | 'PLINE';

type BaseEntity = {
  id: string;
  type: EntityType;
  layer: string;
  color?: string;
};

type LineEntity = BaseEntity & {
  type: 'LINE';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

type CircleEntity = BaseEntity & {
  type: 'CIRCLE';
  x: number;
  y: number;
  r: number;
};

type TextEntity = BaseEntity & {
  type: 'TEXT';
  x: number;
  y: number;
  text: string;
  size: number;
};

type PlineEntity = BaseEntity & {
  type: 'PLINE';
  points: Array<{ x: number; y: number }>;
  closed?: boolean;
};

type Entity = LineEntity | CircleEntity | TextEntity | PlineEntity;

type LayerState = {
  name: string;
  visible: boolean;
};

type SurveyPoint = {
  id: string;
  name: string;
  code?: string;
  x: number;
  y: number;
  z?: number;
};

type OpenCadResult = {
  ok: boolean;
  sourceType: 'DXF' | 'DWG' | 'JWW' | 'CSV' | 'SIMA';
  entities?: Entity[];
  rawText?: string;
  rawBase64?: string;
  fileName: string;
  message?: string;
};

type DwgOpenResult = {
  ok: boolean;
  previewEntities?: Entity[];
  rawBase64?: string;
  message?: string;
};

type JwwOpenResult = {
  ok: boolean;
  previewEntities?: Entity[];
  convertedDxfText?: string;
  rawText?: string;
  message?: string;
};

interface IDwgBridge {
  isAvailable(): Promise<boolean>;
  openDwg(uri: string, fileName: string): Promise<DwgOpenResult>;
}

interface IJwwBridge {
  isAvailable(): Promise<boolean>;
  openJww(uri: string, fileName: string): Promise<JwwOpenResult>;
}

const SCREEN = Dimensions.get('window');
const CANVAS_W = SCREEN.width - 24;
const CANVAS_H = Math.max(380, Math.floor(SCREEN.height * 0.45));

const DEFAULT_COLOR = '#60a5fa';
const DEFAULT_TEXT_COLOR = '#e5e7eb';
const DEFAULT_CIRCLE_COLOR = '#f59e0b';

const sampleEntities: Entity[] = [
  { id: 'L1', type: 'LINE', layer: '0', color: '#60a5fa', x1: 0, y1: 0, x2: 120, y2: 0 },
  { id: 'L2', type: 'LINE', layer: '0', color: '#60a5fa', x1: 120, y1: 0, x2: 120, y2: 80 },
  { id: 'L3', type: 'LINE', layer: '0', color: '#60a5fa', x1: 120, y1: 80, x2: 0, y2: 80 },
  { id: 'L4', type: 'LINE', layer: '0', color: '#60a5fa', x1: 0, y1: 80, x2: 0, y2: 0 },
  { id: 'P1', type: 'PLINE', layer: 'ROAD', color: '#34d399', points: [{ x: -10, y: -10 }, { x: 150, y: -10 }, { x: 170, y: 10 }] },
  { id: 'C1', type: 'CIRCLE', layer: 'POINT', color: '#f59e0b', x: 60, y: 40, r: 8 },
  { id: 'T1', type: 'TEXT', layer: 'TEXT', color: '#e5e7eb', x: 5, y: 90, text: 'SAMPLE', size: 8 },
];

function nextId(prefix: string, entities: Entity[]) {
  const nums = entities
    .filter((e) => e.id.startsWith(prefix))
    .map((e) => Number(e.id.replace(prefix, '')))
    .filter((v) => !Number.isNaN(v));
  return `${prefix}${(nums.length ? Math.max(...nums) : 0) + 1}`;
}

function parseNum(v: string) {
  const n = Number(v);
  if (Number.isNaN(n)) throw new Error(`数値変換できません: ${v}`);
  return n;
}

function splitCommand(raw: string) {
  const tokens = raw.match(/"[^"]*"|[^\s]+/g) ?? [];
  return tokens.map((t) => t.replace(/^"|"$/g, ''));
}

function dxfPairs(text: string) {
  const lines = text.replace(/\r/g, '').split('\n');
  const out: Array<{ code: string; value: string }> = [];
  for (let i = 0; i < lines.length - 1; i += 2) {
    out.push({ code: lines[i].trim(), value: lines[i + 1].trim() });
  }
  return out;
}

function colorIndexToHex(aci?: string) {
  const table: Record<string, string> = {
    '1': '#ff0000',
    '2': '#ffff00',
    '3': '#00ff00',
    '4': '#00ffff',
    '5': '#0000ff',
    '6': '#ff00ff',
    '7': '#ffffff',
    '8': '#808080',
    '9': '#c0c0c0',
  };
  return table[aci ?? ''] ?? undefined;
}

function parseDxfLite(text: string): Entity[] {
  const pairs = dxfPairs(text);
  const entities: Entity[] = [];

  let i = 0;
  while (i < pairs.length) {
    if (pairs[i].code === '0' && ['LINE', 'CIRCLE', 'TEXT', 'LWPOLYLINE'].includes(pairs[i].value)) {
      const kind = pairs[i].value;
      i += 1;
      let layer = '0';
      let color: string | undefined;
      const bag: Record<string, string[]> = {};

      while (i < pairs.length && pairs[i].code !== '0') {
        const c = pairs[i].code;
        const v = pairs[i].value;
        if (!bag[c]) bag[c] = [];
        bag[c].push(v);
        if (c === '8') layer = v || '0';
        if (c === '62') color = colorIndexToHex(v);
        i += 1;
      }

      if (kind === 'LINE') {
        entities.push({
          id: `L${entities.length + 1}`,
          type: 'LINE',
          layer,
          color: color ?? DEFAULT_COLOR,
          x1: Number(bag['10']?.[0] ?? 0),
          y1: Number(bag['20']?.[0] ?? 0),
          x2: Number(bag['11']?.[0] ?? 0),
          y2: Number(bag['21']?.[0] ?? 0),
        });
      }

      if (kind === 'CIRCLE') {
        entities.push({
          id: `C${entities.length + 1}`,
          type: 'CIRCLE',
          layer,
          color: color ?? DEFAULT_CIRCLE_COLOR,
          x: Number(bag['10']?.[0] ?? 0),
          y: Number(bag['20']?.[0] ?? 0),
          r: Number(bag['40']?.[0] ?? 0),
        });
      }

      if (kind === 'TEXT') {
        entities.push({
          id: `T${entities.length + 1}`,
          type: 'TEXT',
          layer,
          color: color ?? DEFAULT_TEXT_COLOR,
          x: Number(bag['10']?.[0] ?? 0),
          y: Number(bag['20']?.[0] ?? 0),
          size: Number(bag['40']?.[0] ?? 6),
          text: bag['1']?.[0] ?? '',
        });
      }

      if (kind === 'LWPOLYLINE') {
        const xs = (bag['10'] ?? []).map(Number);
        const ys = (bag['20'] ?? []).map(Number);
        const points = xs.map((x, idx) => ({ x, y: ys[idx] ?? 0 }));
        entities.push({
          id: `P${entities.length + 1}`,
          type: 'PLINE',
          layer,
          color: color ?? '#34d399',
          points,
          closed: (bag['70']?.[0] ?? '0') === '1',
        });
      }
    } else {
      i += 1;
    }
  }

  return entities;
}

function serializeDxfLite(entities: Entity[]): string {
  const rows: string[] = ['0', 'SECTION', '2', 'ENTITIES'];

  entities.forEach((e) => {
    if (e.type === 'LINE') {
      rows.push('0', 'LINE', '8', e.layer, '10', String(e.x1), '20', String(e.y1), '11', String(e.x2), '21', String(e.y2));
    }
    if (e.type === 'CIRCLE') {
      rows.push('0', 'CIRCLE', '8', e.layer, '10', String(e.x), '20', String(e.y), '40', String(e.r));
    }
    if (e.type === 'TEXT') {
      rows.push('0', 'TEXT', '8', e.layer, '10', String(e.x), '20', String(e.y), '40', String(e.size), '1', e.text);
    }
    if (e.type === 'PLINE') {
      rows.push('0', 'LWPOLYLINE', '8', e.layer, '90', String(e.points.length), '70', e.closed ? '1' : '0');
      e.points.forEach((p) => rows.push('10', String(p.x), '20', String(p.y)));
    }
  });

  rows.push('0', 'ENDSEC', '0', 'EOF');
  return rows.join('\n');
}

function cloneEntity(entity: Entity, entities: Entity[]): Entity {
  if (entity.type === 'LINE') return { ...entity, id: nextId('L', entities) };
  if (entity.type === 'CIRCLE') return { ...entity, id: nextId('C', entities) };
  if (entity.type === 'TEXT') return { ...entity, id: nextId('T', entities) };
  return { ...entity, id: nextId('P', entities), points: entity.points.map((p) => ({ ...p })) };
}

function moveEntity(entity: Entity, dx: number, dy: number): Entity {
  if (entity.type === 'LINE') return { ...entity, x1: entity.x1 + dx, y1: entity.y1 + dy, x2: entity.x2 + dx, y2: entity.y2 + dy };
  if (entity.type === 'CIRCLE') return { ...entity, x: entity.x + dx, y: entity.y + dy };
  if (entity.type === 'TEXT') return { ...entity, x: entity.x + dx, y: entity.y + dy };
  return { ...entity, points: entity.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
}

function scaleEntity(entity: Entity, factor: number): Entity {
  if (entity.type === 'LINE') return { ...entity, x1: entity.x1 * factor, y1: entity.y1 * factor, x2: entity.x2 * factor, y2: entity.y2 * factor };
  if (entity.type === 'CIRCLE') return { ...entity, x: entity.x * factor, y: entity.y * factor, r: entity.r * factor };
  if (entity.type === 'TEXT') return { ...entity, x: entity.x * factor, y: entity.y * factor, size: Math.max(1, entity.size * factor) };
  return { ...entity, points: entity.points.map((p) => ({ x: p.x * factor, y: p.y * factor })) };
}

function getEntityColor(entity: Entity) {
  if (entity.color) return entity.color;
  if (entity.type === 'CIRCLE') return DEFAULT_CIRCLE_COLOR;
  if (entity.type === 'TEXT') return DEFAULT_TEXT_COLOR;
  if (entity.type === 'PLINE') return '#34d399';
  return DEFAULT_COLOR;
}

function parseDelimitedLine(line: string): string[] {
  const values: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && (ch === ',' || ch === '\t' || ch === ';')) {
      values.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }

  values.push(current.trim());
  return values;
}

function parseCsvSurvey(text: string): SurveyPoint[] {
  const lines = text
    .replace(/\r/g, '')
    .split('\n')
    .map((v) => v.trim())
    .filter(Boolean)
    .filter((v) => !v.startsWith('#') && !v.startsWith('//'));

  if (!lines.length) return [];

  const rows = lines.map(parseDelimitedLine).filter((r) => r.length > 0);
  if (!rows.length) return [];

  const header = rows[0].map((v) => v.toUpperCase());
  const looksLikeHeader = header.some((v) => ['NO', 'NAME', 'PT', 'POINT', 'POINTNAME', 'CODE', 'X', 'Y', 'Z', 'H'].includes(v));
  const normalizeNum = (v: string) => Number(String(v).replace(/,/g, ''));

  if (looksLikeHeader) {
    const idxName = header.findIndex((v) => ['NAME', 'PT', 'POINT', 'POINTNAME'].includes(v));
    const idxCode = header.findIndex((v) => v === 'CODE');
    const idxX = header.findIndex((v) => v === 'X');
    const idxY = header.findIndex((v) => v === 'Y');
    const idxZ = header.findIndex((v) => v === 'Z' || v === 'H');

    return rows
      .slice(1)
      .map((r, i) => ({
        id: `P${i + 1}`,
        name: idxName >= 0 ? (r[idxName] || `P${i + 1}`) : `P${i + 1}`,
        code: idxCode >= 0 ? (r[idxCode] || undefined) : undefined,
        x: normalizeNum(r[idxX] ?? ''),
        y: normalizeNum(r[idxY] ?? ''),
        z: idxZ >= 0 && r[idxZ] !== undefined && r[idxZ] !== '' ? normalizeNum(r[idxZ]) : undefined,
      }))
      .filter((p) => !Number.isNaN(p.x) && !Number.isNaN(p.y));
  }

  return rows
    .map((r, i) => {
      const firstIsName = Number.isNaN(Number(r[0] ?? ''));
      if (firstIsName) {
        const hasCode = r[1] && Number.isNaN(Number(r[1]));
        return {
          id: `P${i + 1}`,
          name: r[0] || `P${i + 1}`,
          code: hasCode ? r[1] : undefined,
          x: normalizeNum(hasCode ? r[2] ?? '' : r[1] ?? ''),
          y: normalizeNum(hasCode ? r[3] ?? '' : r[2] ?? ''),
          z: hasCode ? (r[4] ? normalizeNum(r[4]) : undefined) : (r[3] ? normalizeNum(r[3]) : undefined),
        };
      }
      return {
        id: `P${i + 1}`,
        name: `P${i + 1}`,
        code: undefined,
        x: normalizeNum(r[0] ?? ''),
        y: normalizeNum(r[1] ?? ''),
        z: r[2] ? normalizeNum(r[2]) : undefined,
      };
    })
    .filter((p) => !Number.isNaN(p.x) && !Number.isNaN(p.y));
}

function parseSimaText(text: string): SurveyPoint[] {
  const lines = text
    .replace(/\r/g, '')
    .split('\n')
    .map((v) => v.trim())
    .filter(Boolean);

  const points: SurveyPoint[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.startsWith('A01')) continue;

    const cleaned = line.replace(/\$/g, '').replace(/,+$/, '');
    const cols = cleaned.split(',').map((v) => v.trim());
    if (cols.length < 5) continue;

    const name = cols[1] || `P${points.length + 1}`;
    const code = cols[2] || undefined;
    const x = Number(cols[3]);
    const y = Number(cols[4]);
    const z = cols[5] !== undefined && cols[5] !== '' ? Number(cols[5]) : undefined;

    if (Number.isNaN(x) || Number.isNaN(y)) continue;

    points.push({
      id: `P${points.length + 1}`,
      name,
      code,
      x,
      y,
      z,
    });
  }

  if (points.length) return points;
  return parseCsvSurvey(text);
}

function surveyPointsToEntities(
  points: SurveyPoint[],
  options?: {
    swapXY?: boolean;
    pointRadius?: number;
    textSize?: number;
    labelOffset?: number;
    includeZ?: boolean;
  },
) {
  const swapXY = options?.swapXY ?? false;
  const pointRadius = options?.pointRadius ?? 1.5;
  const textSize = options?.textSize ?? 2.5;
  const labelOffset = options?.labelOffset ?? 1.5;
  const includeZ = options?.includeZ ?? true;
  const out: Entity[] = [];

  points.forEach((p, i) => {
    const px = swapXY ? p.y : p.x;
    const py = swapXY ? p.x : p.y;
    const namePart = p.code ? `${p.name}-${p.code}` : p.name;
    const label = includeZ && p.z !== undefined ? `${namePart} (${p.z})` : namePart;

    out.push({
      id: `CSP${i + 1}`,
      type: 'CIRCLE',
      layer: 'POINT',
      color: '#f97316',
      x: px,
      y: py,
      r: pointRadius,
    });

    out.push({
      id: `TSP${i + 1}`,
      type: 'TEXT',
      layer: 'POINT_NAME',
      color: '#e5e7eb',
      x: px + labelOffset,
      y: py + labelOffset,
      text: label,
      size: textSize,
    });
  });

  return out;
}

class MockDwgBridge implements IDwgBridge {
  async isAvailable(): Promise<boolean> {
    return false;
  }

  async openDwg(_uri: string, fileName: string): Promise<DwgOpenResult> {
    return {
      ok: false,
      message: `DWGブリッジ未接続: ${fileName}\n次は iOSネイティブ側で ODA Drawings SDK を接続してください。`,
    };
  }
}

class MockJwwBridge implements IJwwBridge {
  async isAvailable(): Promise<boolean> {
    return false;
  }

  async openJww(_uri: string, fileName: string): Promise<JwwOpenResult> {
    return {
      ok: false,
      message: `JWWブリッジ未接続: ${fileName}\n次は JWW→DXF 変換エンジン、または自前パーサを接続してください。`,
    };
  }
}

class CadFileOpenService {
  constructor(
    private dwgBridge: IDwgBridge,
    private jwwBridge: IJwwBridge,
  ) {}

  async openFile(
    uri: string,
    fileName: string,
    rawTextLoader: () => Promise<string>,
    surveyOptions?: { swapXY?: boolean; pointRadius?: number; textSize?: number; includeZ?: boolean },
  ): Promise<OpenCadResult> {
    const lower = fileName.toLowerCase();

    if (lower.endsWith('.dxf')) {
      const text = await rawTextLoader();
      const entities = parseDxfLite(text);
      return {
        ok: entities.length > 0,
        sourceType: 'DXF',
        entities,
        rawText: text,
        fileName,
        message: entities.length ? `DXF読込成功: ${entities.length}件` : 'DXF内に読み込める図形がありません。',
      };
    }

    if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
      const text = await rawTextLoader();
      const points = parseCsvSurvey(text);
      const entities = surveyPointsToEntities(points, surveyOptions);
      return {
        ok: entities.length > 0,
        sourceType: 'CSV',
        entities,
        rawText: text,
        fileName,
        message: entities.length ? `CSV読込成功: ${points.length}点` : 'CSV内に読み込める点がありません。',
      };
    }

    if (lower.endsWith('.sima') || lower.endsWith('.sim') || lower.endsWith('.ssi') || lower.endsWith('.txtsima')) {
      const text = await rawTextLoader();
      const points = parseSimaText(text);
      const entities = surveyPointsToEntities(points, surveyOptions);
      return {
        ok: entities.length > 0,
        sourceType: 'SIMA',
        entities,
        rawText: text,
        fileName,
        message: entities.length ? `SIMA読込成功: ${points.length}点` : 'SIMA内に読み込める点がありません。',
      };
    }

    if (lower.endsWith('.dwg')) {
      const result = await this.dwgBridge.openDwg(uri, fileName);
      return {
        ok: result.ok,
        sourceType: 'DWG',
        entities: result.previewEntities,
        rawBase64: result.rawBase64,
        fileName,
        message: result.message,
      };
    }

    if (lower.endsWith('.jww') || lower.endsWith('.jwc')) {
      const result = await this.jwwBridge.openJww(uri, fileName);
      let entities: Entity[] | undefined = result.previewEntities;
      let rawText: string | undefined = result.rawText;

      if (!entities && result.convertedDxfText) {
        rawText = result.convertedDxfText;
        entities = parseDxfLite(result.convertedDxfText);
      }

      return {
        ok: result.ok,
        sourceType: 'JWW',
        entities,
        rawText,
        fileName,
        message: result.message,
      };
    }

    const text = await rawTextLoader();
    return {
      ok: false,
      sourceType: 'DXF',
      rawText: text,
      fileName,
      message: '未対応拡張子です。',
    };
  }
}

const cadOpenService = new CadFileOpenService(new MockDwgBridge(), new MockJwwBridge());

export default function App() {
  const [entities, setEntities] = useState<Entity[]>(sampleEntities);
  const [layers, setLayers] = useState<LayerState[]>([]);
  const [command, setCommand] = useState('');
  const [log, setLog] = useState<string[]>([
    '起動完了',
    '例: OPEN',
    '例: IMPORTSIMA',
    '例: SWAPXY ON',
    '例: POINTSIZE 1.5',
    '例: TEXT 10 95 "測点A"',
  ]);
  const [scale, setScale] = useState(3);
  const [panX, setPanX] = useState(80);
  const [panY, setPanY] = useState(220);
  const [dxfText, setDxfText] = useState('');
  const [currentFileName, setCurrentFileName] = useState('untitled.dxf');
  const [swapXY, setSwapXY] = useState(false);
  const [pointRadius, setPointRadius] = useState(1.5);
  const [pointTextSize, setPointTextSize] = useState(2.5);
  const [showPointZ, setShowPointZ] = useState(true);
  const [undoStack, setUndoStack] = useState<Entity[][]>([]);
  const [redoStack, setRedoStack] = useState<Entity[][]>([]);

  useEffect(() => {
    setLayers((prev) => {
      const prevMap = new Map(prev.map((l) => [l.name, l.visible]));
      const names = Array.from(new Set(entities.map((e) => e.layer)));
      return names.map((name) => ({ name, visible: prevMap.get(name) ?? true }));
    });
  }, [entities]);

  const visibleLayers = useMemo(() => new Map(layers.map((l) => [l.name, l.visible])), [layers]);
  const visibleEntities = useMemo(() => entities.filter((e) => visibleLayers.get(e.layer) !== false), [entities, visibleLayers]);

  const appendLog = (msg: string) => setLog((prev) => [msg, ...prev].slice(0, 120));

  const commitEntities = (next: Entity[], message?: string) => {
    setUndoStack((prev) => [...prev, entities.map((e) => JSON.parse(JSON.stringify(e)))].slice(-50));
    setRedoStack([]);
    setEntities(next);
    if (message) appendLog(message);
  };

  const worldToScreenX = (x: number) => x * scale + panX;
  const worldToScreenY = (y: number) => panY - y * scale;

  const importDxfFromText = (text: string, fileName = 'imported.dxf') => {
    const parsed = parseDxfLite(text);
    if (!parsed.length) {
      Alert.alert('DXF取込', '読み込める図形がありませんでした。');
      return;
    }
    setUndoStack((prev) => [...prev, entities.map((e) => JSON.parse(JSON.stringify(e)))].slice(-50));
    setRedoStack([]);
    setEntities(parsed);
    setCurrentFileName(fileName);
    appendLog(`DXF取込: ${parsed.length}件`);
  };

  const importSurveyText = (text: string, fileName: string, kind: 'CSV' | 'SIMA') => {
    const points = kind === 'CSV' ? parseCsvSurvey(text) : parseSimaText(text);
    if (!points.length) {
      Alert.alert(`${kind}取込`, '読み込める点データがありませんでした。');
      return;
    }

    const effectiveSwapXY = true;
    const surveyEntities = surveyPointsToEntities(points, {
      swapXY: effectiveSwapXY,
      pointRadius,
      textSize: pointTextSize,
      labelOffset: pointRadius,
      includeZ: showPointZ,
    });

    const next = [...entities, ...surveyEntities];
    setUndoStack((prev) => [...prev, entities.map((e) => JSON.parse(JSON.stringify(e)))].slice(-50));
    setRedoStack([]);
    setEntities(next);
    setCurrentFileName(fileName);
    setDxfText(text);
    setSwapXY(true);
    appendLog(`${kind}追加取込: ${points.length}点 / 追加図形 ${surveyEntities.length}件`);
  };

  const openFile = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/octet-stream', 'text/plain', 'application/dxf', '*/*'],
        multiple: false,
        copyToCacheDirectory: true,
      });

      if (result.canceled || !result.assets?.length) return;

      const asset = result.assets[0];
      const fileName = asset.name || 'unknown';
      const uri = asset.uri;

      const opened = await cadOpenService.openFile(
        uri,
        fileName,
        async () => await FileSystem.readAsStringAsync(uri),
        {
          swapXY: true,
          pointRadius,
          textSize: pointTextSize,
          includeZ: showPointZ,
        },
      );

      setCurrentFileName(fileName);
      setDxfText(opened.rawText ?? '');

      if (opened.entities?.length) {
        setUndoStack((prev) => [...prev, entities.map((e) => JSON.parse(JSON.stringify(e)))].slice(-50));
        setRedoStack([]);
        if (opened.sourceType === 'CSV' || opened.sourceType === 'SIMA') {
          setEntities([...entities, ...opened.entities]);
          setSwapXY(true);
        } else {
          setEntities(opened.entities);
        }
      }

      if (opened.ok) {
        appendLog(`${opened.sourceType}読込: ${fileName}`);
        if (opened.message) appendLog(opened.message);
      } else {
        Alert.alert(`${opened.sourceType}読込`, opened.message ?? '読込失敗');
        appendLog(`${opened.sourceType}未読込: ${fileName}`);
      }
    } catch (e) {
      Alert.alert('OPENエラー', e instanceof Error ? e.message : '読込失敗');
    }
  };

  const saveDxf = async (shareAfterSave = false) => {
    try {
      const text = serializeDxfLite(entities);
      setDxfText(text);
      const filename = currentFileName.toLowerCase().endsWith('.dxf') ? currentFileName : 'drawing_export.dxf';
      const uri = `${FileSystem.cacheDirectory ?? FileSystem.documentDirectory}${filename}`;
      await FileSystem.writeAsStringAsync(uri, text, { encoding: FileSystem.EncodingType.UTF8 });
      appendLog(`DXF保存: ${filename}`);
      if (shareAfterSave) {
        const available = await Sharing.isAvailableAsync();
        if (available) {
          await Sharing.shareAsync(uri);
          appendLog('共有完了');
        } else {
          Alert.alert('共有不可', 'この環境では共有できません。');
        }
      } else {
        Alert.alert('保存完了', filename);
      }
    } catch (e) {
      Alert.alert('保存エラー', e instanceof Error ? e.message : '保存失敗');
    }
  };

  const loadSampleDxf = () => {
    const text = [
      '0','SECTION','2','ENTITIES',
      '0','LINE','8','A','10','0','20','0','11','100','21','0',
      '0','LWPOLYLINE','8','ROAD','90','3','70','0','10','0','20','0','10','50','20','20','10','80','20','15',
      '0','CIRCLE','8','B','10','50','20','30','40','12',
      '0','TEXT','8','TXT','10','10','20','60','40','8','1','測点A',
      '0','ENDSEC','0','EOF',
    ].join('\n');
    setDxfText(text);
    appendLog('サンプルDXFを貼付');
  };

  const runCommand = async (override?: string) => {
    const raw = (override ?? command).trim();
    if (!raw) return;
    const parts = splitCommand(raw);
    const cmd = (parts[0] || '').toUpperCase();

    try {
      if (cmd === 'OPEN') {
        await openFile();
      } else if (cmd === 'NEW' || cmd === 'CLEAR') {
        commitEntities([], '新規図面');
        setCurrentFileName('untitled.dxf');
      } else if (cmd === 'LINE') {
        if (parts.length < 5) throw new Error('LINE x1 y1 x2 y2 [layer]');
        const entity: LineEntity = {
          id: nextId('L', entities),
          type: 'LINE',
          layer: parts[5] ?? '0',
          color: DEFAULT_COLOR,
          x1: parseNum(parts[1]),
          y1: parseNum(parts[2]),
          x2: parseNum(parts[3]),
          y2: parseNum(parts[4]),
        };
        commitEntities([...entities, entity], `作成: ${entity.id}`);
      } else if (cmd === 'RECT') {
        if (parts.length < 5) throw new Error('RECT x1 y1 x2 y2 [layer]');
        const x1 = parseNum(parts[1]);
        const y1 = parseNum(parts[2]);
        const x2 = parseNum(parts[3]);
        const y2 = parseNum(parts[4]);
        const layer = parts[5] ?? '0';
        const r1: LineEntity = { id: nextId('L', entities), type: 'LINE', layer, color: DEFAULT_COLOR, x1, y1, x2, y2: y1 };
        const r2: LineEntity = { id: nextId('L', [...entities, r1]), type: 'LINE', layer, color: DEFAULT_COLOR, x1: x2, y1, x2, y2 };
        const r3: LineEntity = { id: nextId('L', [...entities, r1, r2]), type: 'LINE', layer, color: DEFAULT_COLOR, x1: x2, y1: y2, x2: x1, y2 };
        const r4: LineEntity = { id: nextId('L', [...entities, r1, r2, r3]), type: 'LINE', layer, color: DEFAULT_COLOR, x1, y1: y2, x2: x1, y2: y1 };
        commitEntities([...entities, r1, r2, r3, r4], '矩形作成');
      } else if (cmd === 'PLINE') {
        if (parts.length < 5) throw new Error('PLINE x1 y1 x2 y2 ... [C]');
        const isClosed = parts[parts.length - 1].toUpperCase() === 'C';
        const coordParts = isClosed ? parts.slice(1, -1) : parts.slice(1);
        if (coordParts.length % 2 !== 0) throw new Error('PLINEの座標数が不正です');
        const points: Array<{ x: number; y: number }> = [];
        for (let i = 0; i < coordParts.length; i += 2) {
          points.push({ x: parseNum(coordParts[i]), y: parseNum(coordParts[i + 1]) });
        }
        const entity: PlineEntity = { id: nextId('P', entities), type: 'PLINE', layer: '0', color: '#34d399', points, closed: isClosed };
        commitEntities([...entities, entity], `作成: ${entity.id}`);
      } else if (cmd === 'CIRCLE') {
        if (parts.length < 4) throw new Error('CIRCLE x y r [layer]');
        const entity: CircleEntity = { id: nextId('C', entities), type: 'CIRCLE', layer: parts[4] ?? '0', color: DEFAULT_CIRCLE_COLOR, x: parseNum(parts[1]), y: parseNum(parts[2]), r: parseNum(parts[3]) };
        commitEntities([...entities, entity], `作成: ${entity.id}`);
      } else if (cmd === 'TEXT') {
        if (parts.length < 4) throw new Error('TEXT x y 内容 [size]');
        const maybeSize = Number(parts[parts.length - 1]);
        const hasSize = !Number.isNaN(maybeSize);
        const entity: TextEntity = {
          id: nextId('T', entities),
          type: 'TEXT',
          layer: 'TEXT',
          color: DEFAULT_TEXT_COLOR,
          x: parseNum(parts[1]),
          y: parseNum(parts[2]),
          text: hasSize ? parts.slice(3, -1).join(' ') : parts.slice(3).join(' '),
          size: hasSize ? maybeSize : 8,
        };
        commitEntities([...entities, entity], `作成: ${entity.id}`);
      } else if (cmd === 'MOVE') {
        if (parts.length < 4) throw new Error('MOVE id dx dy');
        const id = parts[1];
        const dx = parseNum(parts[2]);
        const dy = parseNum(parts[3]);
        commitEntities(entities.map((e) => (e.id === id ? moveEntity(e, dx, dy) : e)), `移動: ${id}`);
      } else if (cmd === 'COPY') {
        if (parts.length < 4) throw new Error('COPY id dx dy');
        const id = parts[1];
        const dx = parseNum(parts[2]);
        const dy = parseNum(parts[3]);
        const src = entities.find((e) => e.id === id);
        if (!src) throw new Error(`未検出: ${id}`);
        const copied = moveEntity(cloneEntity(src, entities), dx, dy);
        commitEntities([...entities, copied], `複写: ${id} → ${copied.id}`);
      } else if (cmd === 'DELETE' || cmd === 'ERASE') {
        if (parts.length < 2) throw new Error('DELETE id');
        const id = parts[1];
        commitEntities(entities.filter((e) => e.id !== id), `削除: ${id}`);
      } else if (cmd === 'COLOR') {
        if (parts.length < 3) throw new Error('COLOR id #rrggbb');
        const id = parts[1];
        const color = parts[2];
        commitEntities(entities.map((e) => (e.id === id ? { ...e, color } : e)), `色変更: ${id}`);
      } else if (cmd === 'SCALE') {
        if (parts.length < 3) throw new Error('SCALE id factor / SCALE ALL factor');
        const target = parts[1].toUpperCase();
        const factor = parseNum(parts[2]);
        if (target === 'ALL') {
          commitEntities(entities.map((e) => scaleEntity(e, factor)), `全体倍率: ${factor}`);
        } else {
          commitEntities(entities.map((e) => (e.id === parts[1] ? scaleEntity(e, factor) : e)), `倍率変更: ${parts[1]}`);
        }
      } else if (cmd === 'LAYER') {
        if (parts.length < 3) throw new Error('LAYER レイヤ名 ON/OFF');
        const name = parts[1];
        const value = parts[2].toUpperCase();
        setLayers((prev) => {
          const hit = prev.some((l) => l.name === name);
          return hit ? prev.map((l) => (l.name === name ? { ...l, visible: value === 'ON' } : l)) : [...prev, { name, visible: value === 'ON' }];
        });
        appendLog(`レイヤ ${name}: ${value}`);
      } else if (cmd === 'LAYERS') {
        appendLog(`レイヤ一覧: ${layers.map((l) => `${l.name}=${l.visible ? 'ON' : 'OFF'}`).join(', ')}`);
      } else if (cmd === 'ZOOM') {
        if (parts.length < 2) throw new Error('ZOOM 倍率');
        setScale(parseNum(parts[1]));
        appendLog(`倍率: ${parts[1]}`);
      } else if (cmd === 'PAN') {
        if (parts.length < 3) throw new Error('PAN dx dy');
        const dx = parseNum(parts[1]);
        const dy = parseNum(parts[2]);
        setPanX((v) => v + dx);
        setPanY((v) => v + dy);
        appendLog(`パン: ${dx}, ${dy}`);
      } else if (cmd === 'LIST') {
        appendLog(`図形数: ${entities.length} / 表示中: ${visibleEntities.length} / ファイル: ${currentFileName}`);
      } else if (cmd === 'UNDO') {
        if (!undoStack.length) {
          appendLog('UNDOなし');
        } else {
          const prev = undoStack[undoStack.length - 1];
          setUndoStack((stack) => stack.slice(0, -1));
          setRedoStack((stack) => [...stack, entities.map((e) => JSON.parse(JSON.stringify(e)))].slice(-50));
          setEntities(prev);
          appendLog('UNDO');
        }
      } else if (cmd === 'REDO') {
        if (!redoStack.length) {
          appendLog('REDOなし');
        } else {
          const next = redoStack[redoStack.length - 1];
          setRedoStack((stack) => stack.slice(0, -1));
          setUndoStack((stack) => [...stack, entities.map((e) => JSON.parse(JSON.stringify(e)))].slice(-50));
          setEntities(next);
          appendLog('REDO');
        }
      } else if (cmd === 'IMPORTDXF') {
        importDxfFromText(dxfText, currentFileName);
      } else if (cmd === 'IMPORTCSV') {
        importSurveyText(dxfText, currentFileName.toLowerCase().endsWith('.csv') ? currentFileName : 'import.csv', 'CSV');
      } else if (cmd === 'IMPORTSIMA') {
        importSurveyText(dxfText, currentFileName.toLowerCase().endsWith('.sima') ? currentFileName : 'import.sima', 'SIMA');
      } else if (cmd === 'SWAPXY') {
        if (parts.length < 2) throw new Error('SWAPXY ON/OFF');
        const value = parts[1].toUpperCase() === 'ON';
        setSwapXY(value);
        appendLog(`SWAPXY: ${value ? 'ON' : 'OFF'}`);
      } else if (cmd === 'POINTSIZE') {
        if (parts.length < 2) throw new Error('POINTSIZE 半径');
        const value = parseNum(parts[1]);
        setPointRadius(value);
        appendLog(`POINTSIZE: ${value}`);
      } else if (cmd === 'POINTTEXT') {
        if (parts.length < 2) throw new Error('POINTTEXT 文字高');
        const value = parseNum(parts[1]);
        setPointTextSize(value);
        appendLog(`POINTTEXT: ${value}`);
      } else if (cmd === 'POINTZ') {
        if (parts.length < 2) throw new Error('POINTZ ON/OFF');
        const value = parts[1].toUpperCase() === 'ON';
        setShowPointZ(value);
        appendLog(`POINTZ: ${value ? 'ON' : 'OFF'}`);
      } else if (cmd === 'EXPORTDXF') {
        const txt = serializeDxfLite(entities);
        setDxfText(txt);
        appendLog('DXF文字列を下欄へ出力');
      } else if (cmd === 'SAVEDXF') {
        await saveDxf(false);
      } else if (cmd === 'SHAREDXF') {
        await saveDxf(true);
      } else if (cmd === 'HELP') {
        appendLog('OPEN / NEW / LINE / RECT / PLINE / CIRCLE / TEXT / MOVE / COPY / DELETE / COLOR / SCALE / LAYER / LAYERS / ZOOM / PAN / LIST / UNDO / REDO / IMPORTDXF / IMPORTCSV / IMPORTSIMA / SWAPXY / POINTSIZE / POINTTEXT / POINTZ / EXPORTDXF / SAVEDXF / SHAREDXF');
      } else {
        appendLog(`未対応コマンド: ${cmd}`);
      }
    } catch (error) {
      appendLog(error instanceof Error ? `エラー: ${error.message}` : '不明エラー');
    }

    if (!override) setCommand('');
  };

  return (
    <SafeAreaView style={styles.root}>
      <ScrollView style={styles.container} contentContainerStyle={{ paddingBottom: 36 }}>
        <Text style={styles.title}>現場用ミニCAD プロトタイプ v2</Text>
        <Text style={styles.subtitle}>DXFとCSV/SIMAは本実装済み。DWG/JWWは実際に開くためのブリッジ実装枠まで追加済み。</Text>

        <View style={styles.topInfoCard}>
          <Text style={styles.fileName}>File: {currentFileName}</Text>
          <Text style={styles.infoText}>Survey: swapXY={swapXY ? 'ON' : 'OFF'} / pointR={pointRadius} / text={pointTextSize} / Z={showPointZ ? 'ON' : 'OFF'}</Text>
          <Text style={styles.infoText}>Scale: {scale.toFixed(2)} / Pan: {panX.toFixed(0)}, {panY.toFixed(0)} / Entities: {entities.length}</Text>
        </View>

        <View style={styles.canvasWrap}>
          <Svg width={CANVAS_W} height={CANVAS_H}>
            <Rect x={0} y={0} width={CANVAS_W} height={CANVAS_H} fill="#111827" />

            {Array.from({ length: 20 }).map((_, i) => (
              <Line key={`gx-${i}`} x1={i * 40} y1={0} x2={i * 40} y2={CANVAS_H} stroke="#1f2937" strokeWidth={1} />
            ))}
            {Array.from({ length: 20 }).map((_, i) => (
              <Line key={`gy-${i}`} x1={0} y1={i * 40} x2={CANVAS_W} y2={i * 40} stroke="#1f2937" strokeWidth={1} />
            ))}

            {visibleEntities.map((e) => {
              const stroke = getEntityColor(e);

              if (e.type === 'LINE') {
                return <Line key={e.id} x1={worldToScreenX(e.x1)} y1={worldToScreenY(e.y1)} x2={worldToScreenX(e.x2)} y2={worldToScreenY(e.y2)} stroke={stroke} strokeWidth={2} />;
              }

              if (e.type === 'CIRCLE') {
                return <Circle key={e.id} cx={worldToScreenX(e.x)} cy={worldToScreenY(e.y)} r={Math.max(1, e.r * scale)} stroke={stroke} strokeWidth={2} fill="transparent" />;
              }

              if (e.type === 'PLINE') {
                const pts = e.points.map((p) => `${worldToScreenX(p.x)},${worldToScreenY(p.y)}`).join(' ');
                const ptsClosed = e.closed && e.points.length ? `${pts} ${worldToScreenX(e.points[0].x)},${worldToScreenY(e.points[0].y)}` : pts;
                return <Polyline key={e.id} points={ptsClosed} fill="none" stroke={stroke} strokeWidth={2} />;
              }

              return <SvgText key={e.id} x={worldToScreenX(e.x)} y={worldToScreenY(e.y)} fontSize={Math.max(8, e.size * 1.5)} fill={stroke}>{e.text}</SvgText>;
            })}
          </Svg>
        </View>

        <View style={styles.quickButtonRow}>
          <TouchableOpacity style={styles.primaryBtn} onPress={() => void openFile()}><Text style={styles.primaryBtnText}>OPEN</Text></TouchableOpacity>
          <TouchableOpacity style={styles.secondaryBtn} onPress={() => loadSampleDxf()}><Text style={styles.secondaryBtnText}>SAMPLE</Text></TouchableOpacity>
          <TouchableOpacity style={styles.secondaryBtn} onPress={() => void runCommand('IMPORTDXF')}><Text style={styles.secondaryBtnText}>IMPORTDXF</Text></TouchableOpacity>
          <TouchableOpacity style={styles.secondaryBtn} onPress={() => void runCommand('IMPORTCSV')}><Text style={styles.secondaryBtnText}>IMPORTCSV</Text></TouchableOpacity>
          <TouchableOpacity style={styles.secondaryBtn} onPress={() => void runCommand('IMPORTSIMA')}><Text style={styles.secondaryBtnText}>IMPORTSIMA</Text></TouchableOpacity>
          <TouchableOpacity style={styles.secondaryBtn} onPress={() => void saveDxf(false)}><Text style={styles.secondaryBtnText}>SAVEDXF</Text></TouchableOpacity>
          <TouchableOpacity style={styles.secondaryBtn} onPress={() => void saveDxf(true)}><Text style={styles.secondaryBtnText}>SHAREDXF</Text></TouchableOpacity>
        </View>

        <View style={styles.commandBox}>
          <Text style={styles.sectionTitle}>コマンド</Text>
          <TextInput
            value={command}
            onChangeText={setCommand}
            placeholder="例: IMPORTSIMA / SWAPXY ON / TEXT 10 95 \"測点A\" 8"
            placeholderTextColor="#9ca3af"
            style={styles.input}
            autoCapitalize="characters"
            onSubmitEditing={() => void runCommand()}
          />
          <View style={styles.buttonRow}>
            <TouchableOpacity style={styles.primaryBtn} onPress={() => void runCommand()}><Text style={styles.primaryBtnText}>実行</Text></TouchableOpacity>
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => setCommand('LIST')}><Text style={styles.secondaryBtnText}>LIST</Text></TouchableOpacity>
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => setCommand('UNDO')}><Text style={styles.secondaryBtnText}>UNDO</Text></TouchableOpacity>
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => setCommand('REDO')}><Text style={styles.secondaryBtnText}>REDO</Text></TouchableOpacity>
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => setCommand('HELP')}><Text style={styles.secondaryBtnText}>HELP</Text></TouchableOpacity>
          </View>
        </View>

        <View style={styles.sectionBox}>
          <Text style={styles.sectionTitle}>レイヤ</Text>
          <View style={styles.layerWrap}>
            {layers.map((layer) => (
              <TouchableOpacity
                key={layer.name}
                style={[styles.layerChip, !layer.visible && styles.layerChipOff]}
                onPress={() => {
                  setLayers((prev) => prev.map((l) => (l.name === layer.name ? { ...l, visible: !l.visible } : l)));
                  appendLog(`レイヤ ${layer.name}: ${layer.visible ? 'OFF' : 'ON'}`);
                }}
              >
                <Text style={styles.layerChipText}>{layer.name} {layer.visible ? 'ON' : 'OFF'}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        <View style={styles.sectionBox}>
          <Text style={styles.sectionTitle}>DXF / CSV / SIMA 入出力</Text>
          <TextInput
            multiline
            value={dxfText}
            onChangeText={setDxfText}
            style={styles.dxfArea}
            placeholder="ここにDXF文字列やCSV/SIMAテキストを貼る"
            placeholderTextColor="#9ca3af"
          />
          <View style={styles.buttonRow}>
            <TouchableOpacity style={styles.primaryBtn} onPress={() => void runCommand('IMPORTDXF')}><Text style={styles.primaryBtnText}>DXF取込</Text></TouchableOpacity>
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => void runCommand('IMPORTCSV')}><Text style={styles.secondaryBtnText}>CSV取込</Text></TouchableOpacity>
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => void runCommand('IMPORTSIMA')}><Text style={styles.secondaryBtnText}>SIMA取込</Text></TouchableOpacity>
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => void runCommand('EXPORTDXF')}><Text style={styles.secondaryBtnText}>DXF出力</Text></TouchableOpacity>
          </View>
        </View>

        <View style={styles.sectionBox}>
          <Text style={styles.sectionTitle}>ログ</Text>
          <Text style={styles.todoText}>CSV/SIMAは既存図面へ追加、読み込み時は自動でSWAPXYを適用します。</Text>
          <View style={styles.logBox}>
            {log.map((item, idx) => <Text key={`${idx}-${item}`} style={styles.logText}>{item}</Text>)}
          </View>
        </View>

        <View style={styles.sectionBox}>
          <Text style={styles.sectionTitle}>測点設定</Text>
          <View style={styles.buttonRow}>
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => setSwapXY((v) => !v)}>
              <Text style={styles.secondaryBtnText}>SWAPXY {swapXY ? 'ON' : 'OFF'}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => setShowPointZ((v) => !v)}>
              <Text style={styles.secondaryBtnText}>POINTZ {showPointZ ? 'ON' : 'OFF'}</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.todoText}>CSV例: No,Name,Code,X,Y,Z</Text>
          <Text style={styles.todoText}>CSV例: P-1,2,100.000,200.000,10.000</Text>
          <Text style={styles.todoText}>SIMA表示例: 1-2 (7.7976)</Text>
          <Text style={styles.todoText}>Zが空欄なら標高は表示しません。</Text>
        </View>

        <View style={styles.sectionBox}>
          <Text style={styles.sectionTitle}>次にそのまま足す部分</Text>
          <Text style={styles.todoText}>1. CSV/SIMAの APPEND / REPLACE 切替</Text>
          <Text style={styles.todoText}>2. 点コード・種別・記号サイズの細分化</Text>
          <Text style={styles.todoText}>3. 座標表の書き出し</Text>
          <Text style={styles.todoText}>4. SIMA実ファイルに合わせた専用パーサ強化</Text>
          <Text style={styles.todoText}>5. 点選択→属性表示→編集</Text>
          <Text style={styles.todoText}>6. SIMA/CSV + DWG背景重ね合わせ</Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#030712',
  },
  container: {
    flex: 1,
    paddingHorizontal: 12,
  },
  title: {
    color: '#f9fafb',
    fontSize: 24,
    fontWeight: '700',
    marginTop: 8,
  },
  subtitle: {
    color: '#cbd5e1',
    marginTop: 6,
    marginBottom: 12,
    lineHeight: 20,
  },
  topInfoCard: {
    backgroundColor: '#111827',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#374151',
    marginBottom: 12,
  },
  fileName: {
    color: '#f9fafb',
    fontWeight: '700',
    marginBottom: 6,
  },
  canvasWrap: {
    borderWidth: 1,
    borderColor: '#374151',
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#111827',
  },
  quickButtonRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 12,
    marginBottom: 12,
    flexWrap: 'wrap',
  },
  infoText: {
    color: '#d1d5db',
    fontSize: 12,
  },
  commandBox: {
    backgroundColor: '#111827',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#374151',
    marginBottom: 12,
  },
  sectionBox: {
    backgroundColor: '#111827',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#374151',
    marginBottom: 12,
  },
  sectionTitle: {
    color: '#f9fafb',
    fontWeight: '700',
    marginBottom: 8,
    fontSize: 16,
  },
  input: {
    backgroundColor: '#1f2937',
    color: '#f9fafb',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: '#4b5563',
  },
  buttonRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 10,
    flexWrap: 'wrap',
  },
  primaryBtn: {
    backgroundColor: '#2563eb',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
  },
  primaryBtnText: {
    color: '#fff',
    fontWeight: '700',
  },
  secondaryBtn: {
    backgroundColor: '#1f2937',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#4b5563',
  },
  secondaryBtnText: {
    color: '#e5e7eb',
    fontWeight: '600',
  },
  layerWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  layerChip: {
    backgroundColor: '#1d4ed8',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  layerChipOff: {
    backgroundColor: '#374151',
  },
  layerChipText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 12,
  },
  dxfArea: {
    minHeight: 220,
    textAlignVertical: 'top',
    backgroundColor: '#030712',
    borderWidth: 1,
    borderColor: '#374151',
    borderRadius: 10,
    padding: 12,
    color: '#e5e7eb',
    fontSize: 12,
  },
  logBox: {
    backgroundColor: '#030712',
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: '#374151',
  },
  logText: {
    color: '#d1d5db',
    fontSize: 12,
    marginBottom: 4,
  },
  todoText: {
    color: '#d1d5db',
    marginBottom: 6,
    lineHeight: 20,
  },
});
