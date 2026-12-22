import argparse
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path

import FinanceDataReader as fdr
import pandas as pd


DEFAULT_MIN_MARCAP = 30_000_000_000  # 300억 원
DEFAULT_START_DATE = "2014-01-01"    # 2018년 이전 과거 매물대 확인용
GAME_MIN_START_DATE = "2018-01-01"   # 게임 블라인드 시작 기준일
MIN_TOTAL_BARS = 150                 # 최소 전체 일봉 수
MIN_BARS_FROM_2018 = 100             # 2018년 이후 최소 일봉 수


def get_filtered_stock_list(min_marcap: int, include_spac: bool = False) -> pd.DataFrame:
    """코스피·코스닥 시총 기준 충족 보통주 목록 반환 (ETF/ETN/우선주/스팩 제외)"""
    print("[1/3] KRX 상장 종목 목록 조회 중...")
    df = fdr.StockListing("KRX")

    code_col = "Code" if "Code" in df.columns else "Symbol"
    marcap_col = "Marcap" if "Marcap" in df.columns else "MarketCap"

    df = df.copy()
    df["Code"] = df[code_col].astype(str).str.strip().str.zfill(6)
    df["Name"] = df["Name"].astype(str).str.strip()
    df["Market"] = df["Market"].astype(str).str.strip()
    df["Marcap"] = pd.to_numeric(df[marcap_col], errors="coerce").fillna(0).astype("int64")

    # 1) 코스피 · 코스닥만 유지 (코넥스 제외)
    valid_markets = {"KOSPI", "KOSDAQ", "KOSDAQ GLOBAL"}
    df = df[df["Market"].isin(valid_markets)]

    # 2) 시가총액 300억 이상
    df = df[df["Marcap"] >= min_marcap]

    # 3) 우선주 제외 (KRX 6자리 코드 끝자리 '0'이 보통주; 영숫자 신코드 대응)
    df = df[df["Code"].str.len() == 6]
    df = df[df["Code"].str.endswith("0")]
    df = df[~df["Name"].str.contains(r"(?:우B|우C|우\(전환\))$", regex=True, na=False)]

    # 4) ETF / ETN 제외 (목록 교차검증 + 종목명 필터)
    etf_codes = set()
    try:
        etf_df = fdr.StockListing("ETF/KR")
        etf_code_col = "Symbol" if "Symbol" in etf_df.columns else "Code"
        etf_codes = set(etf_df[etf_code_col].astype(str).str.strip().str.zfill(6))
    except Exception:
        pass

    if etf_codes:
        df = df[~df["Code"].isin(etf_codes)]
    df = df[~df["Name"].str.contains(r"\bETF\b|\bETN\b|ETN\(", case=False, regex=True, na=False)]

    # 5) 스팩(SPAC) 제외 (기본값)
    if not include_spac:
        df = df[~df["Name"].str.contains(r"스팩|SPAC", case=False, regex=True, na=False)]

    df = df.drop_duplicates(subset=["Code"]).sort_values("Marcap", ascending=False).reset_index(drop=True)
    print(f" -> 필터링 완료: 총 {len(df):,}개 종목")
    return df[["Code", "Name", "Market", "Marcap"]]


def extract_manifest_entry(payload: dict) -> dict:
    candles = payload["candles"]
    return {
        "code": payload["code"],
        "name": payload["name"],
        "market": payload["market"],
        "marcap": payload["marcap"],
        "bars": len(candles),
        "startIdx2018": payload["startIdx2018"],
        "from": candles[0][0],
        "to": candles[-1][0],
    }


def fetch_and_save_stock(
    row: dict,
    stocks_dir: Path,
    start_date: str,
    skip_existing: bool,
    retries: int = 3,
) -> tuple[str, dict | None, str]:
    code = row["Code"]
    name = row["Name"]
    market = "KOSDAQ" if "KOSDAQ" in row["Market"] else row["Market"]
    marcap = int(row["Marcap"])
    out_path = stocks_dir / f"{code}.json"

    if skip_existing and out_path.exists():
        try:
            with out_path.open("r", encoding="utf-8") as f:
                existing = json.load(f)
            if existing.get("candles"):
                return ("skipped", extract_manifest_entry(existing), code)
        except Exception:
            pass

    last_err = ""
    for attempt in range(retries):
        try:
            df = fdr.DataReader(code, start_date)
            if df is None or df.empty:
                return ("empty", None, f"{code}({name}): 데이터 없음")

            df = df[["Open", "High", "Low", "Close", "Volume"]].copy()
            df = df.dropna(subset=["Close"])
            df = df[df["Close"] > 0]
            df = df[~df.index.duplicated(keep="last")].sort_index()

            if len(df) < MIN_TOTAL_BARS:
                return ("short", None, f"{code}({name}): 전체 봉 부족({len(df)})")

            candles = []
            start_idx_2018 = None

            for idx, (dt, r) in enumerate(df.iterrows()):
                date_str = dt.strftime("%Y-%m-%d")
                if start_idx_2018 is None and date_str >= GAME_MIN_START_DATE:
                    start_idx_2018 = idx

                c = int(round(float(r["Close"])))
                o = int(round(float(r["Open"]))) if pd.notna(r["Open"]) and r["Open"] > 0 else c
                h = int(round(float(r["High"]))) if pd.notna(r["High"]) and r["High"] > 0 else max(o, c)
                l = int(round(float(r["Low"]))) if pd.notna(r["Low"]) and r["Low"] > 0 else min(o, c)
                v = int(round(float(r["Volume"]))) if pd.notna(r["Volume"]) and r["Volume"] > 0 else 0

                # 추정 거래대금(원): 당일 대표가((고+저+종)/3) * 거래량
                trading_value = int(round(((h + l + c) / 3.0) * v))
                candles.append([date_str, o, h, l, c, v, trading_value])

            if start_idx_2018 is None or (len(candles) - start_idx_2018) < MIN_BARS_FROM_2018:
                return ("short2018", None, f"{code}({name}): 2018년 이후 봉 부족")

            payload = {
                "code": code,
                "name": name,
                "market": market,
                "marcap": marcap,
                "startIdx2018": start_idx_2018,
                "candles": candles,  # [date, open, high, low, close, volume, tradingValue]
            }

            with out_path.open("w", encoding="utf-8") as f:
                json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))

            return ("ok", extract_manifest_entry(payload), code)

        except Exception as e:
            last_err = str(e)
            time.sleep(0.5 * (attempt + 1))

    return ("error", None, f"{code}({name}): {last_err}")


def main():
    parser = argparse.ArgumentParser(description="코스피·코스닥 블라인드 차트 게임용 일봉 JSON 수집기")
    parser.add_argument("--out", default="data", help="저장 폴더 경로 (기본값: data)")
    parser.add_argument("--start", default=DEFAULT_START_DATE, help="수집 시작일 (기본값: 2014-01-01)")
    parser.add_argument("--min-marcap", type=int, default=DEFAULT_MIN_MARCAP, help="최소 시가총액 원 단위 (기본값: 300억)")
    parser.add_argument("--test", type=int, default=0, help="상위 N개 종목만 테스트 수집 (0이면 전체 수집)")
    parser.add_argument("--workers", type=int, default=4, help="동시 수집 스레드 수 (기본값: 4)")
    parser.add_argument("--include-spac", action="store_true", help="스팩(SPAC) 종목 포함 여부")
    parser.add_argument("--force", action="store_true", help="기존 JSON 파일 무시하고 다시 수집")
    args = parser.parse_args()

    out_dir = Path(args.out)
    stocks_dir = out_dir / "stocks"
    stocks_dir.mkdir(parents=True, exist_ok=True)

    stock_df = get_filtered_stock_list(args.min_marcap, include_spac=args.include_spac)
    if args.test > 0:
        stock_df = stock_df.head(args.test)
        print(f" -> 테스트 모드: 시총 상위 {len(stock_df)}개 종목만 수집합니다.")

    rows = stock_df.to_dict(orient="records")
    total = len(rows)
    manifest_stocks = []
    stats = {"ok": 0, "skipped": 0, "short": 0, "short2018": 0, "empty": 0, "error": 0}
    errors = []

    print(f"[2/3] 일봉 데이터 수집 시작 (대상: {total:,}종목, 시작일: {args.start}, 스레드: {args.workers})")
    started_at = time.time()

    with ThreadPoolExecutor(max_workers=args.workers) as executor:
        futures = [
            executor.submit(
                fetch_and_save_stock,
                row,
                stocks_dir,
                args.start,
                not args.force,
            )
            for row in rows
        ]

        done_count = 0
        for fut in as_completed(futures):
            status, entry, info = fut.result()
            stats[status] = stats.get(status, 0) + 1
            done_count += 1

            if entry is not None:
                manifest_stocks.append(entry)
            elif status == "error":
                errors.append(info)

            if done_count % 50 == 0 or done_count == total:
                elapsed = time.time() - started_at
                print(
                    f" 진행: {done_count:,}/{total:,} "
                    f"(신규 {stats['ok']} | 스킵 {stats['skipped']} | 제외 {stats['short'] + stats['short2018'] + stats['empty']} | 오류 {stats['error']}) "
                    f"- {elapsed:.1f}s"
                )

    manifest_stocks.sort(key=lambda x: x["marcap"], reverse=True)
    manifest = {
        "generatedAt": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "minMarcap": args.min_marcap,
        "startDate": args.start,
        "gameMinStartDate": GAME_MIN_START_DATE,
        "fields": ["date", "open", "high", "low", "close", "volume", "tradingValue"],
        "count": len(manifest_stocks),
        "stocks": manifest_stocks,
    }

    manifest_path = out_dir / "manifest.json"
    with manifest_path.open("w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, separators=(",", ":"))

    print(f"\n[3/3] 완료! 유효 종목 {len(manifest_stocks):,}개 저장 -> {manifest_path}")
    if errors:
        print(f"오류 발생 종목 ({len(errors)}건, 상위 5개): {errors[:5]}")


if __name__ == "__main__":
    main()