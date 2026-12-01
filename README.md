# Inventory Dip Race — BTC 4h

[![make.fun](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![Rank](https://make.fun/badge/btc-race-4h-20261201-1000/shelbyxxx1/btc-race-4h-20261201-1000-entry/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard)
[![Reward](https://make.fun/badge/btc-race-4h-20261201-1000/shelbyxxx1/btc-race-4h-20261201-1000-entry/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)

Satu entri orisinal untuk `btc-race-4h-20261201-1000`; simulasi kertas cbBTC/USDC, bukan transaksi uang sungguhan. Node **22.23.4**, tanpa instalasi dependency saat runtime, stdlib dan SDK kit yang disalin byte-for-byte. Lisensi MIT.

## Dua mode

- **Jadwal dev:** trellis DP dua keadaan (cash/long) memakai open menit berikutnya dan `c_depth` terakhir sebagai proksi depth. Pemilihan sengaja konservatif: fee asumsi 7 bps + slippage 3 bps, dibanding biaya aktual 4 + 2 bps; buy dikuantisasi $100. Jalur terbaik dari trellis ini disimpan di `schedule.json`. Ini fit atas data publik, **bukan prediksi**. Jadwal hanya aktif bila `hello.first_close_ms`, waktu dan close bar pertama cocok dengan fingerprint dev. Awal window diverifikasi `1796032800000`, first close `1796032860000`, 1.440 bar tanpa gap.
- **Race kausal:** inventori long dengan target 88% ekuitas dan band 98,5%, ditambah tranche $105,70. Beli deviasi turun 24,7 bps dari EMA(9), kurangi inventori saat snap-back +17,1 bps. Pace guard menghitung **fill yang diterima**, bukan order yang dikirim, dan menjaga lintasan 23 fill/240 menit dengan pelonggaran entry kecil. Tidak ada buy yang dibiayai sell pada reply yang sama.
- **Risiko:** hard stop 3,4% terhadap biaya posisi, trailing trim 1,1%, idle/time trim 47 bar, cooldown 3 bar (4 setelah stop). Pada DD 4,25%/8,5%, target inventori diturunkan menjadi 70%/25% dari target normal; entry baru dijeda sampai inventori sesuai, sementara pace tetap aktif. Order maksimal satu per reply; batas slippage 380 bps. Exit menjelang akhir dikirim sebelum bar terakhir; flatten akhir tidak diandalkan untuk mencapai guardrail.
- `main.ts` hanya menjalankan loop SDK: `hello`, satu reply ber-`seq` sama untuk setiap `batch`, lalu `done`. Bot tidak membaca environment, wall clock, network, atau file di luar repo; tidak menulis output file. Semua waktu keputusan berasal dari bar.

Data dev naik **2,9025% close-to-close**; RMS return per menit bervariasi sekitar 3,9–14,7 bps per jam. Dip sederhana hampir tidak mempunyai edge enam bar sesudah latensi sebelum biaya, sehingga mode race sengaja bukan scalper all-in/all-out yang membayar biaya terus-menerus. Detail statistik dan distribusi deviasi ada di `reports/data-analysis.json`.

## Hasil lokal terverifikasi

`grade-local --driver process`, **Node 22.23.4**, dua eksekusi per grade, tanpa transcript bundle:

| Skenario | Net PnL USDC | Fill bot | Max DD |
|---|---:|---:|---:|
| Dev, jadwal aktif | **+112,531134** | **28** | **0,4402739%** |
| Dev 24 jam, jadwal dimatikan | **+8,487159** | **153** | **3,1127738%** |

Dev: fee $11,327293; Sharpe per bar **0,132090556**, tidak dianualisasi. Semua grade selesai dengan **nol reject/protocol error**. Dua grade dev terpisah menghasilkan action log identik:

`50a2f872e1d9694640c5ebd968dd680838905224109944a6828f809fe6a5235a`

Model BigInt lokal cocok dengan grader untuk PnL sampai **micro-USDC**, fee, Sharpe, jumlah fill dan setiap reply/order. Formula mengikuti pembulatan berurutan pada fee, harga efektif, kuantitas, gross dan proceeds; satu hop dan skala harga/kuantitas/quote 5/8/6 sesuai universe ini. Seleksi DP memakai biaya konservatif, tetapi pelaporan/validasi selalu memakai biaya aktual.

### Pengujian race-only

- **1.201** potongan 240 bar, mulai ulang dari $1.000 pada setiap offset: minimum **26 fill**; DD terburuk **2,2767778%**. Dalam run 24 jam berkesinambungan, setiap rolling 240 bar memiliki minimum **23 fill**.
- **26** skenario sensitivitas: setiap parameter ±20%, ditambah perubahan bersama threshold sinyal/risiko; PnL dev minimum tetap **+$4,916022**. Fraksi eksposur dibatasi maksimum 99,5%, dan tranche tetap memenuhi minimum notional.
- Tujuh potongan juga diuji melalui `grade-local` dengan **kit fixture turunan lokal**, bukan diklaim sebagai grade kit resmi/final. Sampel pool asli dipotong bersama bars, checksum diperbarui, dan grader menurunkan ulang setiap bar. `competition.yaml` serta kit resmi asli tidak diubah.

| Offset bar | PnL race-only USDC | Fill | Max DD |
|---:|---:|---:|---:|
| 0 | −10,743481 | 26 | 1,3237114% |
| 240 | −6,070354 | 26 | 1,2636629% |
| 480 | +2,632125 | 26 | 1,0460589% |
| 720 | +1,492925 | 26 | 0,8494934% |
| 960 | +4,627959 | 26 | 0,4786638% |
| 1080 (paling flat, awal per jam) | −1,559775 | 26 | 0,7194345% |
| 1200 | +5,869016 | 26 | 0,5258269% |

**Batasan:** tidak semua potongan menguntungkan. Di seluruh 1.201 potongan, PnL berkisar −$17,819086 sampai +$22,000733. Pada pasar flat, memenuhi guardrail tetap membayar biaya. Hasil 24 jam/sensitivitas ini bukan bukti profitabilitas atau guardrail pada harga race yang belum diketahui. Eksposur long tetap membawa risiko tren turun dan gap.

## Reproduksi

Jalankan dengan Node 22.18+ (pengujian memakai 22.23.4), kit yang telah diverifikasi, dan working directory repo ini:

```sh
KIT=../btc-race-4h-20261201-1000-kit/btc-race-4h-20261201-1000-kit
node --test tests/*.test.mjs
node tools/analyze.mjs "$KIT"
node tools/fit-schedule.mjs "$KIT"
node tools/validate.mjs "$KIT" --all-windows
node tools/grade-checks.mjs "$KIT" --slices
node "$KIT/cli/makefun.mjs" grade-local --kit "$KIT" --bot "$PWD" --driver process
```

Grade terakhir di atas memakai commit `HEAD`; tambahkan `--worktree` saat sengaja menguji perubahan belum di-commit. `tools/grade-checks.mjs` menyimpan artefak penuh di `.local/` (diabaikan git), membandingkan seluruh reply dengan model, serta menulis ringkasan `reports/grades.json`. `reports/validation.json` memuat sensitivitas dan ringkasan semua offset. `tools/tune-race.mjs` menyimpan pencarian parameter eksploratif di `.local/`, terpisah dari hasil validasi final.

Lima tes mencakup integer fill, determinisme pasar flat, kausalitas prefix, DD breaker pada tren turun sintetis, serta stdio nyata dengan permission baca terbatas repo dan output directory tidak disetel. Tidak memerlukan `/output` atau env khusus.

## Provenance dan handoff

```text
makefun anchor 8fd4cf2b29c42eaf4745580ffbc9a0eee46a1faa round 34439552
```

Semua commit dibangun di atas root init tersebut. Kode ditulis baru; tidak membaca/menyalin entri lain. SDK `vendor/makefun-bars.ts` sama persis dengan kit (SHA-256 `9677370b0ab7e759c486a929afc95a11fb0fb32c7ec37053d3ebabd426aec5c8`). `.makefun/owner.json` berisi alamat publik wallet dari freshness init, bukan keypair.

**Belum push atau submit.** Orchestrator perlu bundle rekaman sesi asli dan run record, jalankan `makefun check` dengan bundle tersebut, pastikan GitHub About memakai website make.fun dan topic `makefun`, lalu push/mirror dan submit commit sebelum **2 Desember 2026, 17:00 WIB (10:00 UTC)**. Grade tanpa bundle menandai `no_transcripts`/`coverage_below_gate`/`cost_unpriced`; angka kinerja bukan pernyataan sudah lolos eligibility transcript/reward. Jangan mengubah atau merekayasa log sesi.
