/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as XLSX from 'xlsx';
import { Printer, ClipboardList, FileSpreadsheet } from 'lucide-react';
import { Guru, Rombel, SchoolConfig, Siswa } from '../types';
import { getRombels, recordActivity, subscribeToCloudChanges, subscribeToStorage } from '../lib/storage';
import { triggerGooglePrint } from '../lib/print';
import { KopSuratHD } from './KopSuratHD';

interface Props {
  config: SchoolConfig;
  siswa: Siswa[];
  guru: Guru[];
  onToast: (msg: string, isError?: boolean) => void;
}

type Jenis = 'kelas' | 'pjok' | 'pai' | 'ekskul';

const JENIS: Record<Jenis, { label: string; judul: string; mapel: string; ttd: string; re: RegExp }> = {
  kelas: {
    label: 'Guru Kelas',
    judul: 'DAFTAR HADIR SISWA',
    mapel: 'Wali Kelas / Guru Kelas',
    ttd: 'Guru Kelas',
    re: /guru kelas|wali/i,
  },
  pjok: {
    label: 'Guru PJOK',
    judul: 'DAFTAR HADIR SISWA — PJOK',
    mapel: 'Pendidikan Jasmani, Olahraga, dan Kesehatan (PJOK)',
    ttd: 'Guru PJOK',
    re: /pjok|jasmani|penjas|olahraga/i,
  },
  pai: {
    label: 'Guru PAI',
    judul: 'DAFTAR HADIR SISWA — PAI',
    mapel: 'Pendidikan Agama Islam dan Budi Pekerti (PAI)',
    ttd: 'Guru PAI',
    re: /agama|\bpai\b|islam/i,
  },
  ekskul: {
    label: 'Ekstrakurikuler',
    judul: 'DAFTAR HADIR SISWA — EKSTRAKURIKULER',
    mapel: 'Kegiatan Ekstrakurikuler',
    ttd: 'Pembina Ekstrakurikuler',
    re: /ekskul|ekstrakurikuler|pramuka|pembina|pelatih|drumband|tari|silat|futsal/i,
  },
};

const EKSKUL_PRESETS = [
  'Pramuka',
  'Drumband',
  'Pencak Silat',
  'Seni Tari',
  'Futsal / Olahraga',
  'BTQ / Keagamaan',
  'English Club',
  'MIPA / Sains',
  'TIK / Komputer',
];

const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

/** Normalisasi label rombel agar "1A", "1 a", "Rombel 1 A" seragam menjadi "1 A". */
export function normalizeRombelLabel(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/^rombel\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
  return cleaned.replace(/^([1-6])\s*([A-Z]+)$/, '$1 $2');
}

/** Rombel siswa: kolom rombel, atau "Rombel 6 A" di catatan, atau tingkat kelas saja. */
export function rombelOf(s: Siswa): string {
  if (s.rombel && s.rombel.trim()) return normalizeRombelLabel(s.rombel);
  const m = (s.catatan || '').match(/rombel\s+(\d+\s*[A-Za-z]*)/i);
  if (m) return normalizeRombelLabel(m[1]);
  return normalizeRombelLabel(s.kelas || '');
}

const tingkatOf = (s: Siswa) => String(s.kelas || '').trim() || rombelOf(s).charAt(0);
const num = (v: string) => parseInt(v, 10) || 0;

const todayId = () => {
  const d = new Date();
  return `${d.getDate()} ${BULAN[d.getMonth()]} ${d.getFullYear()}`;
};

interface SheetProps {
  config: SchoolConfig;
  jenis: Jenis;
  rows: Siswa[];
  /** Guru Kelas: bulan yang dicetak. */
  year: number;
  month: number; // 0-11
  hariLibur: 'minggu' | 'sabtuminggu';
  /** PJOK / PAI / Ekstrakurikuler: semester (1 = Juli–Desember, 2 = Januari–Juni) dan jumlah pertemuan per bulan. */
  semester: 1 | 2;
  pertemuan: number;
  scopeLabel: string;
  ekskulNama: string;
  jadwalEkskul: string;
  guruNama: string;
  guruNip: string;
  tempatTanggal: string;
  pakaiKop: boolean;
}

const SEM_MONTHS: Record<1 | 2, number[]> = { 1: [6, 7, 8, 9, 10, 11], 2: [0, 1, 2, 3, 4, 5] };
const PX_MM = 25.4 / 96;
const ROW = 6; // tinggi baris Guru Kelas (mm)

const DaftarHadirPages: React.FC<SheetProps> = ({
  config,
  jenis,
  rows,
  year,
  month,
  hariLibur,
  semester,
  pertemuan,
  scopeLabel,
  ekskulNama,
  jadwalEkskul,
  guruNama,
  guruNip,
  tempatTanggal,
  pakaiKop,
}) => {
  const meta = JENIS[jenis];
  const sem = jenis !== 'kelas'; // PJOK, PAI & Ekstrakurikuler: mingguan per semester
  const sheetTitle =
    jenis === 'ekskul' && ekskulNama.trim()
      ? `DAFTAR HADIR SISWA — EKSTRAKURIKULER ${ekskulNama.trim().toUpperCase()}`
      : meta.judul;
  const days = new Date(year, month + 1, 0).getDate();
  const isOff = (d: number) => {
    const w = new Date(year, month, d).getDay();
    return w === 0 || (hariLibur === 'sabtuminggu' && w === 6);
  };
  const months = SEM_MONTHS[semester];
  const per = Math.min(6, Math.max(3, pertemuan));
  const cols = sem ? months.length * per : days;

  const maxCfgLogoH = Math.max(config.logoPemdaHeight || config.logoHeight || 100, config.logoSekolahHeight || config.logoHeight || 100);
  const effectiveLogoH = sem ? 68 : maxCfgLogoH;
  const kopMM = pakaiKop ? ((effectiveLogoH + 24) * PX_MM) : 0;

  // ---- kapasitas halaman (mm)
  const pageMM = sem ? 198 : 192; // tinggi area isi
  const headMM = sem ? 11.5 : 12;
  const titleMM = sem ? 9 : 14;
  const infoMM = sem ? 13 : 22;
  const sigMM = sem ? 28 : 36;
  let rowMM = ROW;
  let chunks: Siswa[][];
  if (sem) {
    const avail = pageMM - kopMM - titleMM - infoMM - headMM - sigMM - 3;
    const fit = avail / Math.max(1, rows.length);
    if (fit >= 3.2) {
      rowMM = Math.min(6, fit);
      chunks = [rows];
    } else {
      rowMM = 4.4;
      const cap1 = Math.floor((pageMM - kopMM - titleMM - infoMM - headMM - 3) / rowMM);
      const capN = Math.floor((pageMM - 8 - headMM - 3) / rowMM);
      chunks = [];
      let i = 0;
      while (i < rows.length) {
        const cap = chunks.length === 0 ? cap1 : capN;
        chunks.push(rows.slice(i, i + cap));
        i += cap;
      }
      const sigRows = Math.ceil(sigMM / rowMM);
      const lastCap = (chunks.length === 1 ? cap1 : capN) - sigRows;
      const last = chunks[chunks.length - 1];
      if (last.length > lastCap) {
        chunks[chunks.length - 1] = last.slice(0, Math.max(0, lastCap));
        chunks.push(last.slice(Math.max(0, lastCap)));
      }
    }
  } else {
    const cap1 = Math.floor((pageMM - kopMM - 36 - headMM) / ROW) - 2;
    const capN = Math.floor((pageMM - 12 - headMM) / ROW) - 2;
    chunks = [];
    let i = 0;
    while (i < rows.length || chunks.length === 0) {
      const cap = chunks.length === 0 ? cap1 : capN;
      chunks.push(rows.slice(i, i + cap));
      i += cap;
    }
    const capLast = (chunks.length === 1 ? cap1 : capN) - 7;
    const last = chunks[chunks.length - 1];
    if (last.length > capLast) {
      chunks[chunks.length - 1] = last.slice(0, capLast);
      chunks.push(last.slice(capLast));
    }
  }

  const L = rows.filter((s) => s.jk === 'L').length;
  const P = rows.filter((s) => s.jk === 'P').length;
  let no = 0;

  const dateColW = 5.2;
  const semColW = Math.max(4.6, Math.min(8, 186 / Math.max(1, cols)));
  const colW = sem ? semColW : dateColW;
  const fs = rowMM >= 4.6 ? 7.5 : rowMM >= 3.9 ? 7 : 6.5;
  const nameW = sem ? 52 : 0;

  const header = (
    <>
      <colgroup>
        <col style={{ width: '7mm' }} />
        <col style={sem ? { width: `${nameW}mm` } : undefined} />
        <col style={{ width: '7mm' }} />
        {Array.from({ length: cols }).map((_, k) => (
          <col key={k} style={{ width: `${colW}mm` }} />
        ))}
        <col style={{ width: '6mm' }} />
        <col style={{ width: '6mm' }} />
        <col style={{ width: '6mm' }} />
      </colgroup>
      <thead>
        <tr>
          <th rowSpan={2}>No</th>
          <th rowSpan={2}>Nama Siswa</th>
          <th rowSpan={2}>L/P</th>
          {sem ? (
            months.map((m) => (
              <th key={m} colSpan={per} className="dh-mstart">
                {BULAN[m]}
              </th>
            ))
          ) : (
            <th colSpan={cols}>{`Tanggal — ${BULAN[month]} ${year}`}</th>
          )}
          <th colSpan={3} className="dh-mstart">Jumlah</th>
        </tr>
        <tr>
          {Array.from({ length: cols }).map((_, k) => (
            <th key={k} className={`${!sem && isOff(k + 1) ? 'dh-off' : ''} ${sem && k % per === 0 ? 'dh-mstart' : ''}`}>
              {sem ? (k % per) + 1 : k + 1}
            </th>
          ))}
          <th className="dh-mstart">S</th>
          <th>I</th>
          <th>A</th>
        </tr>
      </thead>
    </>
  );

  const semLabel = `Semester ${semester} (${semester === 1 ? 'Ganjil' : 'Genap'}) — Tahun Ajaran ${config.tahunAjaran}`;

  return (
    <>
      {chunks.map((chunk, pi) => {
        const isLast = pi === chunks.length - 1;
        return (
          <section
            key={pi}
            className={`dh-page ${sem ? 'dh-sem' : ''}`}
            style={{ ['--dh-row' as string]: `${rowMM}mm`, ['--dh-fs' as string]: `${fs}pt` } as React.CSSProperties}
          >
            {pi === 0 ? (
              <>
                {pakaiKop && (
                  <KopSuratHD config={config} className="dh-kop" logoHeight={sem ? 68 : undefined} />
                )}
                <div className="dh-title">{sheetTitle}</div>
                <div className="dh-info">
                  <div>
                    <div>
                      <span>{jenis === 'ekskul' ? 'Ekstrakurikuler' : 'Mata Pelajaran'}</span>:{' '}
                      {jenis === 'ekskul'
                        ? `${ekskulNama.trim() || 'Ekstrakurikuler'}${jadwalEkskul.trim() ? ` (${jadwalEkskul.trim()})` : ''}`
                        : meta.mapel}
                    </div>
                    <div><span>{jenis === 'ekskul' ? 'Kelompok / Kelas' : 'Kelas / Rombel'}</span>: {scopeLabel}</div>
                    <div><span>{jenis === 'ekskul' ? 'Pembina / Pelatih' : 'Nama Guru'}</span>: {guruNama || '................................'}</div>
                  </div>
                  <div>
                    {sem ? (
                      <div><span>Semester</span>: {semester} ({semester === 1 ? 'Ganjil' : 'Genap'})</div>
                    ) : (
                      <div><span>Bulan / Tahun</span>: {BULAN[month]} {year}</div>
                    )}
                    <div><span>Tahun Ajaran</span>: {config.tahunAjaran}{sem ? '' : ` (Semester ${config.semester})`}</div>
                    <div><span>Jumlah Siswa</span>: {rows.length} (L: {L}, P: {P})</div>
                  </div>
                </div>
              </>
            ) : (
              <div className="dh-title dh-title-sm">
                {sheetTitle} — {scopeLabel} — {sem ? semLabel : `${BULAN[month]} ${year}`} (lanjutan)
              </div>
            )}

            <table className="dh-table">
              {header}
              <tbody>
                {chunk.map((s) => {
                  no++;
                  return (
                    <tr key={s.id}>
                      <td className="dh-c">{no}</td>
                      <td className="dh-nm">{s.nama}</td>
                      <td className="dh-c">{s.jk}</td>
                      {Array.from({ length: cols }).map((_, k) => (
                        <td key={k} className={`${!sem && isOff(k + 1) ? 'dh-off' : ''} ${sem && k % per === 0 ? 'dh-mstart' : ''}`} />
                      ))}
                      <td className="dh-mstart" />
                      <td />
                      <td />
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {isLast && (
              <>
                <div className="dh-ket">
                  Keterangan: isi dengan tanda ✓ atau <b>H</b> = Hadir, <b>S</b> = Sakit, <b>I</b> = Izin, <b>A</b> = Alpa (tanpa keterangan).
                  {sem ? ` Angka 1–${per} di bawah nama bulan = pertemuan mingguan ke-.` : ' Kolom berwarna abu-abu = hari libur.'}
                </div>
                <div className="dh-ttd">
                  <div>
                    <div>Mengetahui,</div>
                    <div>Kepala Sekolah</div>
                    <div className="dh-gap" />
                    <div className="dh-nm2">{config.kepsek}</div>
                    <div>{config.nipKepsek ? `NIP. ${config.nipKepsek}` : ''}</div>
                  </div>
                  <div>
                    <div>{tempatTanggal}</div>
                    <div>
                      {jenis === 'ekskul' && ekskulNama.trim()
                        ? `Pembina ${ekskulNama.trim()}`
                        : `${meta.ttd}${jenis === 'kelas' ? ` ${scopeLabel}` : ''}`}
                    </div>
                    <div className="dh-gap" />
                    <div className="dh-nm2">{guruNama || '................................'}</div>
                    <div>{guruNip ? `NIP. ${guruNip}` : ''}</div>
                  </div>
                </div>
              </>
            )}
          </section>
        );
      })}
    </>
  );
};

export const DaftarHadir: React.FC<Props> = ({ config, siswa, guru, onToast }) => {
  const now = new Date();
  const [jenis, setJenis] = useState<Jenis>('kelas');
  const [semester, setSemester] = useState<1 | 2>(/2|genap/i.test(String(config.semester || '')) ? 2 : 1);
  const [ym, setYm] = useState(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
  const [hariLibur, setHariLibur] = useState<'minggu' | 'sabtuminggu'>('sabtuminggu');
  const [pertemuan, setPertemuan] = useState(5);
  const [pakaiKop, setPakaiKop] = useState(true);
  const [agamaFilter, setAgamaFilter] = useState<'islam' | 'semua'>('semua');
  const [scope, setScope] = useState('');
  const [ekskulPreset, setEkskulPreset] = useState('Pramuka');
  const [ekskulCustom, setEkskulCustom] = useState('');
  const [jadwalEkskul, setJadwalEkskul] = useState('');
  const [pilihPesertaManual, setPilihPesertaManual] = useState(false);
  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set());
  const [pesertaSearch, setPesertaSearch] = useState('');
  const [guruId, setGuruId] = useState('');
  const [manualNama, setManualNama] = useState('');
  const [manualNip, setManualNip] = useState('');
  const [tempatTanggal, setTempatTanggal] = useState(`${config.tempatLaporan || config.desa || ''}${config.tempatLaporan || config.desa ? ', ' : ''}${todayId()}`);

  const [rombels, setRombels] = useState<Rombel[]>(() => getRombels());

  useEffect(() => {
    const syncRombels = () => setRombels(getRombels());
    const u1 = subscribeToStorage(syncRombels);
    const u2 = subscribeToCloudChanges(syncRombels);
    return () => {
      u1();
      u2();
    };
  }, []);

  const aktif = useMemo(() => siswa.filter((s) => s.status === 'Aktif'), [siswa]);

  const rombelCounts = useMemo(() => {
    const map = new Map<string, number>();
    aktif.forEach((s) => {
      const r = rombelOf(s);
      if (r) map.set(r, (map.get(r) || 0) + 1);
    });
    return map;
  }, [aktif]);

  const rombelNames = useMemo(() => {
    const set = new Set<string>(aktif.map(rombelOf).filter(Boolean));
    rombels.forEach((r) => {
      const norm = normalizeRombelLabel(r.nama);
      if (norm) set.add(norm);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id', { numeric: true }));
  }, [aktif, rombels]);

  const activeRombelNames = useMemo(
    () => rombelNames.filter((r) => (rombelCounts.get(r) || 0) > 0),
    [rombelNames, rombelCounts]
  );

  const tingkatNames = useMemo(
    () => Array.from(new Set(aktif.map(tingkatOf).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'id', { numeric: true })),
    [aktif]
  );

  useEffect(() => {
    if (!scope) setScope(activeRombelNames[0] ? `R:${activeRombelNames[0]}` : rombelNames[0] ? `R:${rombelNames[0]}` : tingkatNames[0] ? `T:${tingkatNames[0]}` : '');
  }, [activeRombelNames, rombelNames, tingkatNames, scope]);

  // jenis -> bawaan kolom, filter agama & reset scope ekskul jika berpindah ke kelas/pjok/pai
  useEffect(() => {
    setAgamaFilter(jenis === 'pai' ? 'islam' : 'semua');
    if (jenis !== 'ekskul' && (scope === 'ALL' || scope.startsWith('G:'))) {
      setScope(activeRombelNames[0] ? `R:${activeRombelNames[0]}` : rombelNames[0] ? `R:${rombelNames[0]}` : tingkatNames[0] ? `T:${tingkatNames[0]}` : '');
    }
    if (jenis !== 'ekskul') {
      setPilihPesertaManual(false);
    }
  }, [jenis, scope, activeRombelNames, rombelNames, tingkatNames]);

  const ekskulNama = ekskulPreset === '__custom__' ? ekskulCustom : ekskulPreset;
  const isPerRombelBatch = scope === 'PER_ROMBEL';
  const scopeKind = scope.slice(0, 1);
  const scopeVal = scope.slice(2);
  const scopeLabel =
    scope === 'PER_ROMBEL'
      ? `Semua Rombel (${activeRombelNames.length} Rombel)`
      : scope === 'ALL'
        ? 'Semua Siswa (Kelas 1–6)'
        : scope === 'G:1-3'
          ? 'Kelas 1–3 (Siaga / Kelas Rendah)'
          : scope === 'G:4-6'
            ? 'Kelas 4–6 (Penggalang / Kelas Tinggi)'
            : scopeKind === 'T'
              ? `${scopeVal} (semua rombel)`
              : scopeVal;

  const guruOpts = useMemo(
    () => guru.filter((g) => g.status === 'Aktif' && g.jenisGtk !== 'Tendik').sort((a, b) => a.nama.localeCompare(b.nama, 'id')),
    [guru]
  );

  const findWaliKelasByRombel = (rombelLabel: string): { id: string; nama: string; nip: string } => {
    const target = normalizeRombelLabel(rombelLabel);
    const rb = rombels.find((r) => normalizeRombelLabel(r.nama) === target);
    if (!rb) return { id: '', nama: '', nip: '' };
    const wali =
      (rb.waliKelasId ? guruOpts.find((g) => g.id === rb.waliKelasId) : undefined) ||
      (rb.waliKelasNama ? guruOpts.find((g) => g.nama.toLowerCase() === rb.waliKelasNama!.toLowerCase()) : undefined);
    if (wali) return { id: wali.id, nama: wali.nama, nip: wali.nip || '' };
    return { id: '', nama: rb.waliKelasNama || '', nip: '' };
  };

  // pilih guru otomatis: wali kelas rombel / guru yang jabatan-mengampunya cocok
  useEffect(() => {
    let id = '';
    if (jenis === 'kelas') {
      if (scopeKind === 'R') {
        id = findWaliKelasByRombel(scopeVal).id;
      }
    } else {
      const re = JENIS[jenis].re;
      id = guruOpts.find((g) => re.test(`${g.mengampu || ''} ${g.jabatan || ''}`))?.id || '';
    }
    setGuruId(id);
  }, [jenis, scopeKind, scopeVal, rombels, guruOpts]);

  const gSel = guruOpts.find((g) => g.id === guruId);
  const guruNama = gSel ? gSel.nama : manualNama;
  const guruNip = gSel ? gSel.nip || '' : manualNip;

  const matchesScope = (s: Siswa) => {
    if (scope === 'PER_ROMBEL' || scope === 'ALL') return true;
    if (scope === 'G:1-3') return ['1', '2', '3'].includes(tingkatOf(s));
    if (scope === 'G:4-6') return ['4', '5', '6'].includes(tingkatOf(s));
    return scopeKind === 'T' ? tingkatOf(s) === scopeVal : rombelOf(s) === scopeVal;
  };

  const baseScopeRows = useMemo(() => {
    return aktif
      .filter(matchesScope)
      .filter((s) => agamaFilter === 'semua' || /islam/i.test(s.agama || ''))
      .sort((a, b) => a.nama.localeCompare(b.nama, 'id'));
  }, [aktif, scope, scopeKind, scopeVal, agamaFilter]);

  const filtered = useMemo(() => {
    if (jenis !== 'ekskul' || !pilihPesertaManual) return baseScopeRows;
    return baseScopeRows.filter((s) => !excludedIds.has(s.id));
  }, [baseScopeRows, jenis, pilihPesertaManual, excludedIds]);

  const excluded = useMemo(() => {
    if (agamaFilter === 'semua') return 0;
    return aktif.filter(matchesScope).length - baseScopeRows.length;
  }, [aktif, baseScopeRows, scope, scopeKind, scopeVal, agamaFilter]);

  const togglePeserta = (id: string) => {
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const [yy, mm] = ym.split('-').map(num);
  const resolvedYear = yy || now.getFullYear();
  const resolvedMonth = Math.max(0, (mm || 1) - 1);
  const resolvedPertemuan = Math.min(6, Math.max(3, pertemuan));

  const renderGroups = useMemo(() => {
    if (!isPerRombelBatch) {
      const singleWaliNama =
        jenis === 'kelas' && scopeKind === 'R' && !gSel && !manualNama
          ? findWaliKelasByRombel(scopeVal).nama
          : guruNama;
      const singleWaliNip =
        jenis === 'kelas' && scopeKind === 'R' && !gSel && !manualNama
          ? findWaliKelasByRombel(scopeVal).nip
          : guruNip;
      return filtered.length
        ? [
            {
              key: scope || 'SINGLE',
              label: scopeLabel,
              rows: filtered,
              guruNama: singleWaliNama,
              guruNip: singleWaliNip,
            },
          ]
        : [];
    }

    const byRombel = new Map<string, Siswa[]>();
    filtered.forEach((s) => {
      const r = rombelOf(s) || 'TANPA ROMBEL';
      const arr = byRombel.get(r) || [];
      arr.push(s);
      byRombel.set(r, arr);
    });

    return Array.from(byRombel.entries())
      .sort(([a], [b]) => a.localeCompare(b, 'id', { numeric: true }))
      .map(([rName, rows]) => {
        const sortedRows = [...rows].sort((a, b) => a.nama.localeCompare(b.nama, 'id'));
        if (jenis === 'kelas') {
          const wali = findWaliKelasByRombel(rName);
          return {
            key: `RB_${rName}`,
            label: rName,
            rows: sortedRows,
            guruNama: wali.nama,
            guruNip: wali.nip,
          };
        }
        return {
          key: `RB_${rName}`,
          label: rName,
          rows: sortedRows,
          guruNama,
          guruNip,
        };
      });
  }, [isPerRombelBatch, filtered, scope, scopeKind, scopeVal, scopeLabel, jenis, gSel, manualNama, guruNama, guruNip, rombels, guruOpts]);

  const baseSheetProps = {
    config,
    jenis,
    year: resolvedYear,
    month: resolvedMonth,
    hariLibur,
    semester,
    pertemuan: resolvedPertemuan,
    ekskulNama,
    jadwalEkskul,
    tempatTanggal,
    pakaiKop,
  };

  // pratinjau berskala agar muat di layar
  const wrapRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [innerH, setInnerH] = useState(0);
  const PAGE_PX = 1123; // 297 mm
  useEffect(() => {
    const wrap = wrapRef.current;
    const inner = innerRef.current;
    if (!wrap || !inner) return;
    const update = () => {
      setScale(Math.min(1, Math.max(0.3, (wrap.clientWidth - 16) / PAGE_PX)));
      setInnerH(inner.offsetHeight);
    };
    update();
    const raf = requestAnimationFrame(update);
    if (typeof ResizeObserver === 'undefined') return () => cancelAnimationFrame(raf);
    const ro = new ResizeObserver(update);
    ro.observe(wrap);
    ro.observe(inner);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [renderGroups, jenis, semester, pertemuan, pakaiKop, ym, hariLibur]);

  const makeSafeSheetName = (raw: string, used: Set<string>) => {
    const cleaned = raw.replace(/[\\/?*[\]:]/g, '').trim() || 'DaftarHadir';
    let candidate = cleaned.slice(0, 31);
    let i = 2;
    while (used.has(candidate.toLowerCase())) {
      const suffix = `_${i}`;
      candidate = `${cleaned.slice(0, Math.max(1, 31 - suffix.length))}${suffix}`;
      i++;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  };

  const handleExportExcel = () => {
    if (!renderGroups.length) {
      onToast('Tidak ada siswa aktif pada pilihan ini untuk diekspor.', true);
      return;
    }

    const wb = XLSX.utils.book_new();
    const usedSheets = new Set<string>();
    const meta = JENIS[jenis];
    const sem = jenis !== 'kelas';
    const months = SEM_MONTHS[semester];
    const days = new Date(resolvedYear, resolvedMonth + 1, 0).getDate();
    const sheetTitle =
      jenis === 'ekskul' && ekskulNama.trim()
        ? `DAFTAR HADIR SISWA — EKSTRAKURIKULER ${ekskulNama.trim().toUpperCase()}`
        : meta.judul;

    if (renderGroups.length > 1) {
      const rekapAoa: (string | number)[][] = [
        [`REKAPITULASI DAFTAR HADIR SISWA PER ROMBEL — ${(config.namaSekolah || '').toUpperCase()}`],
        [sem ? `Jenis: ${meta.label} | Semester ${semester} (${semester === 1 ? 'Ganjil' : 'Genap'}) | Tahun Ajaran ${config.tahunAjaran}` : `Jenis: ${meta.label} | Bulan: ${BULAN[resolvedMonth]} ${resolvedYear} | Tahun Ajaran ${config.tahunAjaran}`],
        [],
        ['No', 'Rombel', jenis === 'kelas' ? 'Wali Kelas' : meta.ttd, 'NIP', 'Laki-laki', 'Perempuan', 'Total Siswa'],
      ];
      let sumL = 0;
      let sumP = 0;
      renderGroups.forEach((grp, idx) => {
        const cL = grp.rows.filter((s) => s.jk === 'L').length;
        const cP = grp.rows.filter((s) => s.jk === 'P').length;
        sumL += cL;
        sumP += cP;
        rekapAoa.push([idx + 1, `Rombel ${grp.label}`, grp.guruNama || '-', grp.guruNip || '-', cL, cP, grp.rows.length]);
      });
      rekapAoa.push(['', 'TOTAL SELURUH ROMBEL', '', '', sumL, sumP, sumL + sumP]);
      const wsRekap = XLSX.utils.aoa_to_sheet(rekapAoa);
      wsRekap['!cols'] = [{ wch: 5 }, { wch: 16 }, { wch: 30 }, { wch: 22 }, { wch: 11 }, { wch: 11 }, { wch: 13 }];
      usedSheets.add('rekap per rombel');
      XLSX.utils.book_append_sheet(wb, wsRekap, 'Rekap Per Rombel');
    }

    renderGroups.forEach((grp) => {
      const cL = grp.rows.filter((s) => s.jk === 'L').length;
      const cP = grp.rows.filter((s) => s.jk === 'P').length;
      const colCount = sem ? months.length * resolvedPertemuan : days;
      const ttdRoleLabel =
        jenis === 'ekskul' && ekskulNama.trim()
          ? `Pembina ${ekskulNama.trim()}`
          : `${meta.ttd}${jenis === 'kelas' ? ` ${grp.label}` : ''}`;

      const aoa: (string | number)[][] = [
        [sheetTitle],
        [`${config.namaSekolah || ''} (NPSN: ${config.npsn || '-'})`],
        [
          `${jenis === 'ekskul' ? 'Kelompok / Kelas' : 'Kelas / Rombel'}: ${grp.label}`,
          '',
          '',
          `${ttdRoleLabel}: ${grp.guruNama || '-'}${grp.guruNip ? ` (NIP. ${grp.guruNip})` : ''}`,
        ],
        [
          sem
            ? `Semester ${semester} (${semester === 1 ? 'Ganjil' : 'Genap'}) | Tahun Ajaran ${config.tahunAjaran}`
            : `Bulan: ${BULAN[resolvedMonth]} ${resolvedYear} | Tahun Ajaran ${config.tahunAjaran} (Semester ${config.semester})`,
          '',
          '',
          `Jumlah Siswa: ${grp.rows.length} (L: ${cL}, P: ${cP})`,
        ],
        [],
      ];

      const headerTop: string[] = ['No', 'NIS', 'NISN', 'Nama Siswa', 'L/P'];
      const headerSub: (string | number)[] = ['', '', '', '', ''];
      const merges: XLSX.Range[] = [
        { s: { r: 5, c: 0 }, e: { r: 6, c: 0 } },
        { s: { r: 5, c: 1 }, e: { r: 6, c: 1 } },
        { s: { r: 5, c: 2 }, e: { r: 6, c: 2 } },
        { s: { r: 5, c: 3 }, e: { r: 6, c: 3 } },
        { s: { r: 5, c: 4 }, e: { r: 6, c: 4 } },
      ];

      if (sem) {
        let colCursor = 5;
        months.forEach((mIdx) => {
          headerTop.push(BULAN[mIdx], ...Array(resolvedPertemuan - 1).fill(''));
          for (let p = 1; p <= resolvedPertemuan; p++) headerSub.push(p);
          if (resolvedPertemuan > 1) {
            merges.push({ s: { r: 5, c: colCursor }, e: { r: 5, c: colCursor + resolvedPertemuan - 1 } });
          }
          colCursor += resolvedPertemuan;
        });
      } else {
        headerTop.push(`Tanggal — ${BULAN[resolvedMonth]} ${resolvedYear}`, ...Array(Math.max(0, days - 1)).fill(''));
        for (let d = 1; d <= days; d++) headerSub.push(d);
        if (days > 1) {
          merges.push({ s: { r: 5, c: 5 }, e: { r: 5, c: 5 + days - 1 } });
        }
      }

      const jumlahStartCol = 5 + colCount;
      headerTop.push('Jumlah', '', '');
      headerSub.push('S', 'I', 'A');
      merges.push({ s: { r: 5, c: jumlahStartCol }, e: { r: 5, c: jumlahStartCol + 2 } });

      aoa.push(headerTop, headerSub);

      grp.rows.forEach((s, idx) => {
        aoa.push([
          idx + 1,
          s.nis || '-',
          s.nisn || '-',
          s.nama,
          s.jk,
          ...Array(colCount).fill(''),
          '',
          '',
          '',
        ]);
      });

      aoa.push([]);
      aoa.push([
        `Keterangan: H = Hadir, S = Sakit, I = Izin, A = Alpa.${sem ? ` Angka 1–${resolvedPertemuan} = pertemuan mingguan per bulan.` : ''}`,
      ]);
      aoa.push([]);
      const sigCol = Math.max(6, Math.min(jumlahStartCol - 3, 20));
      const padSig = Array(Math.max(0, sigCol - 1)).fill('');
      aoa.push(['Mengetahui,', ...padSig, tempatTanggal]);
      aoa.push(['Kepala Sekolah', ...padSig, ttdRoleLabel]);
      aoa.push([]);
      aoa.push([]);
      aoa.push([config.kepsek || '-', ...padSig, grp.guruNama || '................................']);
      aoa.push([config.nipKepsek ? `NIP. ${config.nipKepsek}` : '', ...padSig, grp.guruNip ? `NIP. ${grp.guruNip}` : '']);

      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!merges'] = merges;
      ws['!cols'] = [
        { wch: 5 },
        { wch: 12 },
        { wch: 13 },
        { wch: 32 },
        { wch: 5 },
        ...Array(colCount).fill({ wch: sem ? 4.2 : 3.6 }),
        { wch: 4.5 },
        { wch: 4.5 },
        { wch: 4.5 },
      ];

      const sheetLabel = renderGroups.length > 1 ? `Rombel ${grp.label}` : `Rombel ${grp.label}`;
      XLSX.utils.book_append_sheet(wb, ws, makeSafeSheetName(sheetLabel, usedSheets));
    });

    const jenisSlug = jenis === 'ekskul' ? `Ekskul_${(ekskulNama || 'Umum').replace(/\s+/g, '_')}` : JENIS[jenis].label.replace(/\s+/g, '_');
    const periodSlug = sem ? `Sem${semester}` : ym;
    const scopeSlug = isPerRombelBatch ? 'Semua_Rombel' : `Rombel_${scopeLabel.replace(/[^A-Za-z0-9]+/g, '_')}`;
    const fileName = `Daftar_Hadir_${jenisSlug}_${scopeSlug}_${periodSlug}.xlsx`;

    XLSX.writeFile(wb, fileName);
    recordActivity(
      'Daftar Hadir',
      `Export Excel ${JENIS[jenis].label} - ${scopeLabel} (${sem ? `Semester ${semester}` : `Periode ${ym}`})`,
      false,
      'create'
    );
    onToast(
      isPerRombelBatch
        ? `Daftar hadir ${renderGroups.length} rombel berhasil diekspor ke Excel (${fileName}).`
        : `Daftar hadir ${scopeLabel} berhasil diekspor ke Excel (${fileName}).`
    );
  };

  const handlePrint = () => {
    if (!renderGroups.length) {
      onToast('Tidak ada siswa pada pilihan ini.', true);
      return;
    }
    const labelLog = jenis === 'ekskul' ? `Ekstrakurikuler ${ekskulNama || ''}`.trim() : JENIS[jenis].label;
    recordActivity(
      'Daftar Hadir',
      `Cetak/Simpan PDF ${labelLog} - ${scopeLabel} (${jenis === 'kelas' ? `Periode ${ym}` : `Semester ${semester}`})`,
      false,
      'update'
    );
    triggerGooglePrint({
      pageCss: '@page{size:297mm 210mm;margin:0}',
      bodyClass: 'printing-hadir',
      targetRoot: document.getElementById('dh-print-root') || document.body,
    });
  };

  const sel = 'w-full px-3 py-2 text-sm border border-[#D3DDD9] rounded-lg bg-white focus:outline-hidden focus:border-[#0B6B58]';
  const lbl = 'block text-[11px] font-bold text-[#566A6E] mb-1';

  const searchedPickerRows = useMemo(() => {
    const q = pesertaSearch.trim().toLowerCase();
    if (!q) return baseScopeRows;
    return baseScopeRows.filter((s) => `${s.nama} ${rombelOf(s)}`.toLowerCase().includes(q));
  }, [baseScopeRows, pesertaSearch]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[#13262A] font-display flex items-center gap-2">
            <ClipboardList className="w-5 h-5 text-[#0B6B58]" /> Daftar Hadir Siswa
          </h2>
          <p className="text-xs text-[#566A6E] mt-0.5">
            Cetak &amp; ekspor daftar hadir siswa per rombel (1 A, 1 B, 2 A, dst.) atau mingguan semester untuk Guru Kelas, PJOK, PAI, dan Ekstrakurikuler (A4 mendatar).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportExcel}
            className="px-3.5 py-2 rounded-xl bg-white hover:bg-[#F4F8F6] text-[#0B6B58] border border-[#0B6B58]/40 text-sm font-bold flex items-center gap-2 cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4" /> Export Excel
          </button>
          <button
            type="button"
            onClick={handlePrint}
            className="px-4 py-2 rounded-xl bg-[#0B6B58] hover:bg-[#095746] text-white text-sm font-bold flex items-center gap-2 cursor-pointer"
          >
            <Printer className="w-4 h-4" /> {isPerRombelBatch ? `Cetak Semua Rombel (${renderGroups.length})` : 'Cetak / Simpan PDF'}
          </button>
        </div>
      </div>

      <div className="bg-white border border-[#D3DDD9] rounded-xl p-4 space-y-4">
        <div className="flex flex-wrap gap-2">
          {(Object.keys(JENIS) as Jenis[]).map((j) => (
            <button
              key={j}
              type="button"
              onClick={() => setJenis(j)}
              className={`px-4 py-2 rounded-xl text-sm font-bold cursor-pointer border ${
                jenis === j ? 'bg-[#0B6B58] text-white border-[#0B6B58]' : 'bg-white text-[#13262A] border-[#D3DDD9] hover:bg-[#F1F4F2]'
              }`}
            >
              {JENIS[j].label}
            </button>
          ))}
        </div>

        {/* Pilihan Cepat Rombel Kelas 1 A, 1 B, 2 A, dst */}
        {rombelNames.length > 0 && (
          <div className="border border-[#D3DDD9] rounded-xl p-3 bg-[#F8FAF9] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-[#13262A] uppercase tracking-wider">
                Pilih Cepat Rombel Kelas (1 A, 1 B, dst.)
              </span>
              <span className="text-[11px] text-[#566A6E]">
                Total {activeRombelNames.length} rombel aktif &middot; {aktif.length} siswa
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setScope('PER_ROMBEL')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                  scope === 'PER_ROMBEL'
                    ? 'bg-[#0B6B58] text-white border-[#0B6B58]'
                    : 'bg-white text-[#0B6B58] border-[#0B6B58]/40 hover:bg-[#E6F2EE]'
                }`}
              >
                Semua Rombel ({activeRombelNames.length} Rombel)
              </button>
              {rombelNames.map((r) => {
                const count = rombelCounts.get(r) || 0;
                const val = `R:${r}`;
                const active = scope === val;
                return (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setScope(val)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                      active
                        ? 'bg-[#0B6B58] text-white border-[#0B6B58]'
                        : count > 0
                          ? 'bg-white text-[#13262A] border-[#D3DDD9] hover:bg-[#E6F2EE] hover:border-[#0B6B58]/50'
                          : 'bg-gray-50 text-gray-400 border-gray-200 hover:bg-gray-100'
                    }`}
                  >
                    {r} <span className={`font-normal ${active ? 'text-white/85' : 'text-[#566A6E]'}`}>({count})</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {jenis === 'ekskul' && (
            <>
              <div>
                <label className={lbl}>Kegiatan Ekstrakurikuler</label>
                <select className={sel} value={ekskulPreset} onChange={(e) => setEkskulPreset(e.target.value)}>
                  {EKSKUL_PRESETS.map((nm) => (
                    <option key={nm} value={nm}>
                      {nm}
                    </option>
                  ))}
                  <option value="__custom__">— Ketik nama lain —</option>
                </select>
              </div>
              {ekskulPreset === '__custom__' && (
                <div>
                  <label className={lbl}>Nama Ekstrakurikuler</label>
                  <input
                    className={sel}
                    value={ekskulCustom}
                    onChange={(e) => setEkskulCustom(e.target.value)}
                    placeholder="mis. Marching Band / Karawitan"
                  />
                </div>
              )}
              <div>
                <label className={lbl}>Hari / Jadwal Latihan (opsional)</label>
                <input
                  className={sel}
                  value={jadwalEkskul}
                  onChange={(e) => setJadwalEkskul(e.target.value)}
                  placeholder="mis. Sabtu, 14.00 WIB"
                />
              </div>
            </>
          )}

          <div>
            <label className={lbl}>{jenis === 'ekskul' ? 'Kelompok / Kelas Peserta' : 'Kelas / Rombel'}</label>
            <select className={sel} value={scope} onChange={(e) => setScope(e.target.value)}>
              <optgroup label="Cetak / Ekspor Sekaligus">
                <option value="PER_ROMBEL">Semua Rombel (Terpisah Per Rombel: 1 A, 1 B, ...)</option>
              </optgroup>
              {jenis === 'ekskul' && (
                <optgroup label="Gabungan Ekstrakurikuler">
                  <option value="ALL">Semua Siswa Aktif (Kelas 1–6)</option>
                  <option value="G:1-3">Kelas 1–3 (Siaga / Kelas Rendah)</option>
                  <option value="G:4-6">Kelas 4–6 (Penggalang / Kelas Tinggi)</option>
                </optgroup>
              )}
              <optgroup label="Per rombel">
                {rombelNames.map((r) => (
                  <option key={r} value={`R:${r}`}>
                    Rombel {r} ({rombelCounts.get(r) || 0} siswa)
                  </option>
                ))}
              </optgroup>
              <optgroup label="Gabungan satu tingkat">
                {tingkatNames.map((t) => (
                  <option key={t} value={`T:${t}`}>
                    Kelas {t} (semua rombel)
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
          {jenis === 'kelas' ? (
            <>
              <div>
                <label className={lbl}>Bulan</label>
                <input type="month" className={sel} value={ym} onChange={(e) => setYm(e.target.value)} />
              </div>
              <div>
                <label className={lbl}>Hari libur diarsir</label>
                <select className={sel} value={hariLibur} onChange={(e) => setHariLibur(e.target.value as 'minggu' | 'sabtuminggu')}>
                  <option value="sabtuminggu">Sabtu &amp; Minggu</option>
                  <option value="minggu">Minggu saja</option>
                </select>
              </div>
            </>
          ) : (
            <>
              <div>
                <label className={lbl}>Semester (1 lembar = 1 semester)</label>
                <select className={sel} value={semester} onChange={(e) => setSemester(Number(e.target.value) === 2 ? 2 : 1)}>
                  <option value={1}>Semester 1 — Juli s.d. Desember</option>
                  <option value={2}>Semester 2 — Januari s.d. Juni</option>
                </select>
              </div>
              <div>
                <label className={lbl}>Pertemuan mingguan / bulan (3 – 6)</label>
                <input type="number" min={3} max={6} className={sel} value={pertemuan} onChange={(e) => setPertemuan(num(e.target.value))} />
              </div>
            </>
          )}

          {!(isPerRombelBatch && jenis === 'kelas') && (
            <>
              <div>
                <label className={lbl}>{jenis === 'ekskul' ? 'Nama Pembina / Pelatih' : 'Nama guru'}</label>
                <select className={sel} value={guruId} onChange={(e) => setGuruId(e.target.value)}>
                  <option value="">— Ketik manual —</option>
                  {guruOpts.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.nama}
                      {g.jabatan ? ` (${g.jabatan})` : ''}
                    </option>
                  ))}
                </select>
              </div>
              {!gSel && (
                <>
                  <div>
                    <label className={lbl}>{jenis === 'ekskul' ? 'Nama Pembina / Pelatih (manual)' : 'Nama guru (manual)'}</label>
                    <input className={sel} value={manualNama} onChange={(e) => setManualNama(e.target.value)} placeholder="Nama lengkap + gelar" />
                  </div>
                  <div>
                    <label className={lbl}>NIP (opsional)</label>
                    <input className={sel} value={manualNip} onChange={(e) => setManualNip(e.target.value)} />
                  </div>
                </>
              )}
            </>
          )}

          {jenis === 'pai' && (
            <div>
              <label className={lbl}>Siswa yang dicantumkan</label>
              <select className={sel} value={agamaFilter} onChange={(e) => setAgamaFilter(e.target.value as 'islam' | 'semua')}>
                <option value="islam">Hanya yang beragama Islam</option>
                <option value="semua">Semua siswa</option>
              </select>
            </div>
          )}
          <div>
            <label className={lbl}>Kop Surat &amp; Logo</label>
            <select className={sel} value={pakaiKop ? 'ya' : 'tidak'} onChange={(e) => setPakaiKop(e.target.value === 'ya')}>
              <option value="ya">Dengan Kop Resmi &amp; Logo</option>
              <option value="tidak">Tanpa Kop (Kertas Berkop)</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className={lbl}>Tempat, tanggal (di tanda tangan)</label>
            <input className={sel} value={tempatTanggal} onChange={(e) => setTempatTanggal(e.target.value)} />
          </div>
        </div>

        {jenis === 'ekskul' && baseScopeRows.length > 0 && (
          <div className="border border-[#D3DDD9] rounded-xl p-3 bg-[#F8FAF9] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 text-xs font-bold text-[#13262A] cursor-pointer">
                <input
                  type="checkbox"
                  checked={pilihPesertaManual}
                  onChange={(e) => setPilihPesertaManual(e.target.checked)}
                  className="accent-[#0B6B58]"
                />
                Pilih anggota ekskul tertentu saja ({filtered.length} dari {baseScopeRows.length} siswa dipilih)
              </label>
              {pilihPesertaManual && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setExcludedIds(new Set())}
                    className="px-2.5 py-1 text-[11px] font-semibold rounded-lg bg-white border border-[#D3DDD9] text-[#0B6B58] hover:bg-emerald-50 cursor-pointer"
                  >
                    Centang Semua
                  </button>
                  <button
                    type="button"
                    onClick={() => setExcludedIds(new Set(baseScopeRows.map((s) => s.id)))}
                    className="px-2.5 py-1 text-[11px] font-semibold rounded-lg bg-white border border-[#D3DDD9] text-rose-700 hover:bg-rose-50 cursor-pointer"
                  >
                    Kosongkan
                  </button>
                </div>
              )}
            </div>

            {pilihPesertaManual && (
              <div className="space-y-2">
                <input
                  value={pesertaSearch}
                  onChange={(e) => setPesertaSearch(e.target.value)}
                  placeholder="Cari nama atau rombel siswa..."
                  className="w-full sm:w-72 px-2.5 py-1.5 text-xs border border-[#D3DDD9] rounded-lg bg-white focus:outline-hidden focus:border-[#0B6B58]"
                />
                <div className="max-h-44 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 pr-1">
                  {searchedPickerRows.map((s) => {
                    const checked = !excludedIds.has(s.id);
                    return (
                      <label
                        key={s.id}
                        className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer ${
                          checked ? 'bg-white border-[#0B6B58]/40 text-[#13262A]' : 'bg-gray-50 border-gray-200 text-[#566A6E]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => togglePeserta(s.id)}
                          className="accent-[#0B6B58] shrink-0"
                        />
                        <span className="truncate flex-1 font-medium">{s.nama}</span>
                        <span className="text-[10px] font-mono text-[#566A6E] shrink-0">Kls {rombelOf(s)}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="text-xs text-[#566A6E]">
          {isPerRombelBatch ? (
            <>
              <strong className="text-[#13262A]">{renderGroups.length} rombel</strong> ({filtered.length} siswa aktif) akan dicetak dan diekspor terpisah per rombel.
              {jenis === 'kelas' && ' Wali kelas diambil otomatis dari data masing-masing rombel (Menu Data Siswa → Rombongan Belajar).'}
            </>
          ) : (
            <>
              <strong className="text-[#13262A]">{filtered.length} siswa aktif</strong> (Rombel/Kelas: {scopeLabel}) akan dicetak
            </>
          )}
          {excluded > 0 && ` (${excluded} siswa non-Islam tidak dicantumkan)`}.
          {jenis !== 'kelas' && !gSel && ' Pembina/guru belum terpilih otomatis — pilih dari daftar atau ketik manual.'}
        </div>
      </div>

      <div ref={wrapRef} className="dh-preview bg-neutral-200 rounded-xl p-2 overflow-hidden">
        {renderGroups.length === 0 ? (
          <div className="py-16 text-center text-sm text-[#566A6E]">Tidak ada siswa aktif pada pilihan ini.</div>
        ) : (
          <div style={{ height: innerH * scale }}>
            <div ref={innerRef} style={{ transform: `scale(${scale})`, transformOrigin: 'top left', width: PAGE_PX }}>
              {renderGroups.map((grp) => (
                <DaftarHadirPages
                  key={grp.key}
                  {...baseSheetProps}
                  rows={grp.rows}
                  scopeLabel={grp.label}
                  guruNama={grp.guruNama}
                  guruNip={grp.guruNip}
                />
              ))}
            </div>
          </div>
        )}
      </div>

      {createPortal(
        <div id="dh-print-root">
          {renderGroups.map((grp) => (
            <DaftarHadirPages
              key={grp.key}
              {...baseSheetProps}
              rows={grp.rows}
              scopeLabel={grp.label}
              guruNama={grp.guruNama}
              guruNip={grp.guruNip}
            />
          ))}
        </div>,
        document.body
      )}
    </div>
  );
};
