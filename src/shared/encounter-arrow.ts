/**
 * Encodes report rows as an Arrow IPC stream, which DuckDB inserts several times faster than it
 * reads the same rows as JSON, at about a quarter of the size.
 *
 * The arrays are filled directly rather than through apache-arrow's builders, which take longer
 * than the JSON they replace. Text columns hold few distinct values (names, buckets, labels), so
 * they're dictionary encoded: each value is stored once and every row holds its number. List
 * columns hold plain text, since DuckDB-WASM rejects dictionaries inside lists.
 */
import { BASE_COLUMNS, type BaseRow, type SqlType } from './encounter-row';
import {
  Bool,
  type Data,
  DateDay,
  Dictionary,
  Field,
  Float64,
  Int32,
  List,
  makeData,
  makeVector,
  Table,
  tableToIPC,
  Utf8,
  type Vector,
} from 'apache-arrow';

const DAY_MS = 24 * 60 * 60 * 1000;

const encoder = new TextEncoder();

/** One bit per row, set where the row has a value. */
function bitmap(length: number) {
  return new Uint8Array(Math.ceil(length / 8));
}

/** Sets row i's bit: bit i % 8 of byte i / 8, the order Arrow reads them in. */
function setBit(bits: Uint8Array, i: number) {
  // eslint-disable-next-line no-bitwise, no-param-reassign -- a bitmap is filled in place
  bits[i >> 3] |= 1 << (i & 7);
}

/** Utf8 data for the strings, each encoded once however often it repeats. */
function utf8(strings: string[]): Data<Utf8> {
  const encoded = new Map<string, Uint8Array>();
  let bytes = 0;

  for (const s of strings) {
    let b = encoded.get(s);
    if (!b) {
      b = encoder.encode(s);
      encoded.set(s, b);
    }
    bytes += b.length;
  }

  const offsets = new Int32Array(strings.length + 1);
  const values = new Uint8Array(bytes);
  let at = 0;

  for (let i = 0; i < strings.length; i += 1) {
    const b = encoded.get(strings[i])!;
    values.set(b, at);
    at += b.length;
    offsets[i + 1] = at;
  }

  return makeData({
    type: new Utf8(),
    length: strings.length,
    nullCount: 0,
    valueOffsets: offsets,
    data: values,
  });
}

type Rows = readonly Record<string, unknown>[];

function textColumn(rows: Rows, name: string): Vector {
  const n = rows.length;
  const valid = bitmap(n);
  const indices = new Int32Array(n);
  const ids = new Map<string, number>();
  const values: string[] = [];
  let nulls = 0;

  for (let i = 0; i < n; i += 1) {
    const value = rows[i][name] as string | null;

    if (value === null) {
      nulls += 1;
      continue;
    }

    let id = ids.get(value);
    if (id === undefined) {
      id = values.length;
      ids.set(value, id);
      values.push(value);
    }
    indices[i] = id;
    setBit(valid, i);
  }

  return makeVector(
    makeData({
      type: new Dictionary(new Utf8(), new Int32()),
      length: n,
      nullCount: nulls,
      nullBitmap: valid,
      data: indices,
      dictionary: makeVector(utf8(values)),
    }),
  );
}

function listColumn(rows: Rows, name: string): Vector {
  const n = rows.length;
  const offsets = new Int32Array(n + 1);
  const items: string[] = [];

  for (let i = 0; i < n; i += 1) {
    for (const item of rows[i][name] as string[]) {
      items.push(item);
    }
    offsets[i + 1] = items.length;
  }

  return makeVector(
    makeData({
      type: new List(new Field('item', new Utf8(), true)),
      length: n,
      nullCount: 0,
      valueOffsets: offsets,
      child: utf8(items),
    }),
  );
}

function booleanColumn(rows: Rows, name: string): Vector {
  const values = bitmap(rows.length);

  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i][name]) {
      setBit(values, i);
    }
  }

  return makeVector(
    makeData({ type: new Bool(), length: rows.length, nullCount: 0, data: values }),
  );
}

/** Days since 1970-01-01 of a 'yyyy-MM-dd' date. */
function epochDay(date: string) {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day) / DAY_MS;
}

function numberColumn(rows: Rows, name: string, type: 'DATE' | 'INTEGER' | 'DOUBLE'): Vector {
  const n = rows.length;
  const valid = bitmap(n);
  const values = type === 'DOUBLE' ? new Float64Array(n) : new Int32Array(n);
  // a few thousand distinct dates across every row
  const days = new Map<string, number>();
  let nulls = 0;

  for (let i = 0; i < n; i += 1) {
    const value = rows[i][name] as number | string | null;

    if (value === null) {
      nulls += 1;
      continue;
    }

    if (type === 'DATE') {
      let day = days.get(value as string);
      if (day === undefined) {
        day = epochDay(value as string);
        days.set(value as string, day);
      }
      values[i] = day;
    } else {
      values[i] = value as number;
    }
    setBit(valid, i);
  }

  const props = { length: n, nullCount: nulls, nullBitmap: valid };

  if (values instanceof Float64Array) {
    return makeVector(makeData({ ...props, type: new Float64(), data: values }));
  }

  if (type === 'DATE') {
    return makeVector(makeData({ ...props, type: new DateDay(), data: values }));
  }

  return makeVector(makeData({ ...props, type: new Int32(), data: values }));
}

function column(rows: Rows, name: string, type: SqlType): Vector {
  switch (type) {
    case 'VARCHAR':
      return textColumn(rows, name);
    case 'VARCHAR[]':
      return listColumn(rows, name);
    case 'BOOLEAN':
      return booleanColumn(rows, name);
    default:
      return numberColumn(rows, name, type);
  }
}

/** The rows as an Arrow IPC stream whose columns DuckDB reads as BASE_COLUMNS' types. */
export function encodeBaseRows(rows: readonly BaseRow[]): Uint8Array {
  const columns = Object.fromEntries(
    Object.entries(BASE_COLUMNS).map(([name, type]) => [
      name,
      column(rows as unknown as Rows, name, type),
    ]),
  );

  return tableToIPC(new Table(columns), 'stream');
}
