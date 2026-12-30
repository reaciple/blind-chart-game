import json
from pathlib import Path
import FinanceDataReader as fdr
import pandas as pd

START_DATE = "2014-01-01"
OUT_DIR = Path("data")
OUT_DIR.mkdir(parents=True, exist_ok=True)

TARGETS = [
    ("KS11", "KOSPI", ["KS11", "^KS11"]),
    ("KQ11", "KOSDAQ", ["KQ11", "^KQ11"]),
]

for file_code, label, symbols in TARGETS:
    df = None
    for sym in symbols:
        try:
            tmp = fdr.DataReader(sym, START_DATE)
            if tmp is not None and not tmp.empty:
                df = tmp
                print(f"[OK] {label} ({sym}) 수집 성공: {len(df):,}봉")
                break
        except Exception as e:
            print(f"[RETRY] {sym} 실패: {e}")

    if df is None or df.empty:
        print(f"[ERROR] {label} 데이터를 가져오지 못했습니다.")
        continue

    df = df[["Open", "High", "Low", "Close", "Volume"]].dropna(subset=["Close"])
    df = df[df["Close"] > 0]
    df = df[~df.index.duplicated(keep="last")].sort_index()

    candles = []
    for dt, r in df.iterrows():
        c = round(float(r["Close"]), 2)
        o = round(float(r["Open"]), 2) if pd.notna(r["Open"]) and r["Open"] > 0 else c
        h = round(float(r["High"]), 2) if pd.notna(r["High"]) and r["High"] > 0 else max(o, c)
        l = round(float(r["Low"]), 2) if pd.notna(r["Low"]) and r["Low"] > 0 else min(o, c)
        v = int(round(float(r["Volume"]))) if pd.notna(r["Volume"]) and r["Volume"] > 0 else 0
        candles.append([dt.strftime("%Y-%m-%d"), o, h, l, c, v])

    out_path = OUT_DIR / f"{file_code}.json"
    with out_path.open("w", encoding="utf-8") as f:
        json.dump(
            {"code": file_code, "name": label, "candles": candles},
            f,
            ensure_ascii=False,
            separators=(",", ":"),
        )
    print(f" -> 저장 완료: {out_path}")