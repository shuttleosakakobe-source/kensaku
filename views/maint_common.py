"""メンテナンス業務（商品発注／ルート変更／契約内容変更）で共通して使う定数・ヘルパー関数。
route_view.py / contract_view.py / order_view.py から読み込まれる。"""
import io
import streamlit as st
import pandas as pd
import requests
import json
import os
import re
import threading
import time
import concurrent.futures
from datetime import timezone, timedelta, datetime, date


GAS_URL = "https://script.google.com/macros/s/AKfycbwvdmyHj_VgN_Q8azYypr82zyOk8p-j2wObG1rtvGTbpkeMWtMPAmkKqmfb11xDM09Rtg/exec"
CUSTOMER_MASTER_CSV = "https://docs.google.com/spreadsheets/d/1AkMb1J2m3VZAIyMCKmr3T3E8-kJB0BDDdWQJuEn7YGc/gviz/tq?tqx=out:csv&gid=127347205"
CUSTOMER_MASTER_SHEET_URL = "https://docs.google.com/spreadsheets/d/1AkMb1J2m3VZAIyMCKmr3T3E8-kJB0BDDdWQJuEn7YGc/edit?gid=127347205#gid=127347205"

# ご契約データ（顧客コードごとの契約週・曜日・担当者コードからルートコードを計算するための参照シート）
CONTRACT_DATA_CSV = "https://docs.google.com/spreadsheets/d/1AkMb1J2m3VZAIyMCKmr3T3E8-kJB0BDDdWQJuEn7YGc/gviz/tq?tqx=out:csv&gid=2011677989"
CONTRACT_DATA_SHEET_URL = "https://docs.google.com/spreadsheets/d/1AkMb1J2m3VZAIyMCKmr3T3E8-kJB0BDDdWQJuEn7YGc/edit?gid=2011677989#gid=2011677989"

# ご契約データシートの列（0始まり）：顧客コード(A)=0、担当者コード(E)=4、担当者名(F)=5、曜日(G)=6、契約週M/N/O/P=12/13/14/15
CONTRACT_COL_CUST_CODE = 0
CONTRACT_WEEK_COLS = [12, 13, 14, 15]  # M, N, O, P → 週1, 週2, 週3, 週4

# ルート担当表（日付 × 担当者のマトリクス。A列=日付、B列=曜日、C列=基本ルート、
# D列以降＝担当者ごとの列で、見出しがその人の氏名、セルの値がその日その人が担当する
# 実際のルートコード）。管理職チェックで、申請のルートコード・納品日・担当者が
# この表と一致しているかを確認するために使う。
ROUTE_ROSTER_CSV = "https://docs.google.com/spreadsheets/d/1AkMb1J2m3VZAIyMCKmr3T3E8-kJB0BDDdWQJuEn7YGc/gviz/tq?tqx=out:csv&gid=1244262789"
ROUTE_ROSTER_STAFF_COL_START = 3  # D列（0始まり）から担当者ごとの列が始まる

# 業務担当コメント通知用シート（TAB3「業務担当」で、差戻しとは別に申請者への連絡コメントを
# 残せるようにするための共有シート。列（0始まり）：
# 0=タイムスタンプ, 1=モード名, 2=顧客コード, 3=顧客名, 4=申請者（通知先）,
# 5=コメント本文, 6=記入した業務担当者, 7=確認済みフラグ, 8=確認日時）
STAFF_COMMENT_SHEET_URL = "https://docs.google.com/spreadsheets/d/1iiiCnlP0_wLgIJ092qiorb-Dj4O1GwNt_J9z92VXQNI/edit?gid=876912853#gid=876912853"
STAFF_COMMENT_CSV = "https://docs.google.com/spreadsheets/d/1iiiCnlP0_wLgIJ092qiorb-Dj4O1GwNt_J9z92VXQNI/gviz/tq?tqx=out:csv&gid=876912853"

# TAB5用：加盟店別 印刷フォーマットのスプレッドシート（DEST_SHEET_URLとは別シート／gidが違う点に注意）
PRINT_SHEET_ID = "1iiiCnlP0_wLgIJ092qiorb-Dj4O1GwNt_J9z92VXQNI"


def build_print_pdf_url(row_end=46, col_end=5, gid=None):
    """印刷フォーマットシートのA1〜(row_end, col_end)の範囲をPDFとして書き出すURLを作る
    （row_end/col_endは0始まりの終端。col_end=5はA〜E列を含む。
    gidは呼び出し側（商品発注はPRINT_SHEET_GID、ルート変更はROUTE_PRINT_SHEET_GID、
    契約内容変更はCC_PRINT_SHEET_GID）が明示的に渡す）"""
    params = {
        "format": "pdf",
        "gid": gid,
        "size": "A4",
        "portrait": "true",
        "fitw": "true",
        "top_margin": "0.4",
        "bottom_margin": "0.4",
        "left_margin": "0.4",
        "right_margin": "0.4",
        "sheetnames": "false",
        "printtitle": "false",
        "pagenumbers": "false",
        "gridlines": "false",
        "fzr": "false",
        "horizontal_alignment": "CENTER",
        "vertical_alignment": "TOP",
        "r1": "0",
        "c1": "0",
        "r2": str(row_end),
        "c2": str(col_end),
    }
    query = "&".join(f"{k}={v}" for k, v in params.items())
    return f"https://docs.google.com/spreadsheets/d/{PRINT_SHEET_ID}/export?{query}"

# 日本時間（JST = UTC+9）のタイムゾーン定義
JST = timezone(timedelta(hours=+9), 'JST')


def post_to_gas(payload, timeout=30):
    """GAS Webアプリへ書き込みリクエストを送る共通ヘルパー。
    顧客マスター・ご契約データの一括置き換え（REPLACE_CUSTOMER_MASTER/REPLACE_CONTRACT_DATA）は
    数千行規模になることがあり、既定の30秒では読み取りタイムアウトになることがあるため、
    呼び出し側で長めのtimeoutを指定できるようにしている。
    💡 タイムアウトはあくまでPython側が応答を待つのをやめるだけで、GAS側の処理自体は
    そのまま継続・完了することが多い。タイムアウトエラーが出た場合も、実際にはシートへの
    書き込みが成功している可能性があるため、再試行前にスプレッドシートの内容を確認すること。"""
    headers = {"Content-Type": "application/json"}
    try:
        response = requests.post(GAS_URL, data=json.dumps(payload), headers=headers, timeout=timeout)
        return response.json()
    except Exception as e:
        return {"status": "error", "message": str(e)}


# 💡 参照用データ（顧客マスター・ご契約データ・ルート担当表）は1万行を超えて読み込みが重い。
#    以前は15秒ごと、かつ承認・転記などの操作のたびに読み直しを待たされていた。
#    そこで、読み込みから15秒過ぎていたら、画面を待たせずに裏で読み直しておく。
#    ただし30秒より古いデータは使わず、その場合だけ読み直しが終わるのを待つ
#    （＝シートを直接直した内容は、30秒ほどでアプリに反映される）。
MASTER_REFRESH_SECONDS = 15
MASTER_MAX_AGE_SECONDS = 30
SHEET_CACHE_SECONDS = 15
MASTER_CSV_URLS = {CUSTOMER_MASTER_CSV, CONTRACT_DATA_CSV, ROUTE_ROSTER_CSV}


def _fetch_csv(url, **kwargs):
    """Google SheetsのCSVを取得してDataFrameにする（キャッシュなしの本体）。
    💡 pd.read_csv(url)はタイムアウトを指定できず、通信状況が悪いとリクエストが
    ハングしたまま返ってこなくなり、画面が「読み込み中」のまま固まって見える
    原因になっていた。requests.getで明示的にタイムアウトを設定してから
    pd.read_csvに渡すことで、一定時間で確実にエラーとして打ち切られるようにする。
    💡 呼び出し側がstorage_options={"User-Agent": ...}を渡してくる場合がある
    （元はfsspec経由でpd.read_csvがURLを直接開く際にヘッダーを渡すためのもの）。
    ここではrequests.get自体のheadersとして使うため、kwargsから取り出して
    pd.read_csvには渡さない（io.StringIOにはstorage_optionsを渡せないため）。
    💡 keep_default_na=Falseを指定する。これが無いと、セルの値が偶然
    pandasの既定の欠損値扱いの文字列（"NA"・"N/A"・"NULL"・"None"・"null"等）と
    一致した場合、dtype=strを指定していても強制的に欠損値（NaN）として読み込まれて
    しまい、スプレッドシート上にはちゃんと文字が入っているのにアプリ上では空欄に
    なって消えて見える、という不具合の原因になっていた（例：ルートコードが
    たまたま"NA"だった場合に、変更前・変更後ルートが表示されなくなる）。"""
    storage_options = kwargs.pop("storage_options", None)
    headers = storage_options if isinstance(storage_options, dict) else None
    response = requests.get(url, timeout=20, headers=headers)
    response.raise_for_status()
    kwargs.setdefault("keep_default_na", False)
    return pd.read_csv(io.StringIO(response.text), dtype=str, **kwargs)


@st.cache_data(ttl=SHEET_CACHE_SECONDS)
def _read_sheet_csv(url, **kwargs):
    return _fetch_csv(url, **kwargs)


class _MasterStore:
    """参照用データを全利用者で共有して持ち、裏で読み直す入れ物。"""

    def __init__(self):
        self._lock = threading.Lock()
        self._loaded = {}   # キー → (読み込み開始時刻, DataFrame)
        self._loading = {}  # キー → 読み込み中のFuture
        self._executor = concurrent.futures.ThreadPoolExecutor(max_workers=3)

    def _load(self, url, kwargs):
        # 💡 読み込み中にシートが直された場合に備え、時刻は「開始時点」を記録する
        started = time.monotonic()
        return started, _fetch_csv(url, **kwargs)

    def _finish(self, key, future):
        with self._lock:
            # 💡 clear()より前に始まった読み込みは、置き換え前の古い内容なので捨てる
            if self._loading.get(key) is not future:
                return
            del self._loading[key]
            if future.exception() is None:
                self._loaded[key] = future.result()

    def _refresh_if_old(self, url, kwargs):
        """必要なら裏で読み直しを始める。戻り値: (今あるデータ, 読み込み中のFuture)"""
        key = (url, repr(sorted(kwargs.items())))
        with self._lock:
            loaded, future = self._loaded.get(key), self._loading.get(key)
            if future is not None:
                return loaded, future
            if loaded is not None and time.monotonic() - loaded[0] <= MASTER_REFRESH_SECONDS:
                return loaded, None
            future = self._executor.submit(self._load, url, kwargs)
            self._loading[key] = future
        # ロックの外で登録する（既に完了していると、この場で_finishが呼ばれるため）
        future.add_done_callback(lambda f: self._finish(key, f))
        return loaded, future

    def warm(self, url, **kwargs):
        self._refresh_if_old(url, kwargs)

    def get(self, url, **kwargs):
        loaded, future = self._refresh_if_old(url, kwargs)
        if loaded is None or time.monotonic() - loaded[0] > MASTER_MAX_AGE_SECONDS:
            loaded = future.result()  # 読み込みエラーは従来通り呼び出し側へ伝える
        return loaded[1].copy()

    def clear(self):
        with self._lock:
            self._loaded.clear()
            self._loading.clear()


_master_store = _MasterStore()


def read_csv_cached(url, **kwargs):
    """Google SheetsのCSVをキャッシュ付きで読み込む共通ヘルパー。
    参照用データ（MASTER_CSV_URLS）は_MasterStore、それ以外は15秒のキャッシュを使う。
    承認・差戻し・削除・転記など自分の操作の直後で確実に最新データが欲しい場合は、
    clear_sheet_cache(操作したシートのCSV URL, ...) を呼んでからこの関数を呼び出す。"""
    if url in MASTER_CSV_URLS:
        return _master_store.get(url, **kwargs)
    return _read_sheet_csv(url, **kwargs)


def clear_sheet_cache(*csv_urls):
    """申請・処理シートのキャッシュを消す。URLを渡すとそのシートだけを消す
    （業務担当コメントのシートは、操作と同時に書き込むことが多いため必ず一緒に消す）。
    URLを渡さない場合は、申請・処理シートを全て消す。
    💡 以前は操作のたびに全シート（9モード分＋顧客マスター等）を消していたため、
    1件処理するごとに約20シートを読み直していた。"""
    if not csv_urls:
        _read_sheet_csv.clear()
        return
    for url in csv_urls:
        _read_sheet_csv.clear(url)
    _read_sheet_csv.clear(STAFF_COMMENT_CSV, header=None)


def clear_master_cache():
    """顧客マスター・ご契約データを画面から置き換えた直後に、すぐ反映させる。"""
    _master_store.clear()


def _prefetch_tab_sheets(tab_no, target_csv, dest_csv):
    """タブが使うシートを同時に読み込んでキャッシュに入れておく。
    申請タブでは、検索ボタンを押す前に参照用データの読み直しも裏で始めておく（待たない）。
    （タブ本体は1枚ずつ順番に読むため、キャッシュが切れた直後は枚数分だけ待たされる）"""
    jobs = {
        1: [(target_csv, {}), (STAFF_COMMENT_CSV, {"header": None})],
        2: [(target_csv, {}), (STAFF_COMMENT_CSV, {"header": None})],
        3: [(target_csv, {}), (dest_csv, {})],
    }.get(tab_no)
    if tab_no == 1:
        user_agent = {"User-Agent": "Mozilla/5.0"}
        _master_store.warm(CUSTOMER_MASTER_CSV, storage_options=user_agent)
        _master_store.warm(CONTRACT_DATA_CSV, storage_options=user_agent)
        _master_store.warm(ROUTE_ROSTER_CSV, header=None)
    if not jobs:
        return

    def _load(job):
        try:
            read_csv_cached(job[0], **job[1])
        except Exception:
            pass  # 読み込みエラーは、タブ本体が読み込むときに従来通り表示する

    with concurrent.futures.ThreadPoolExecutor(max_workers=len(jobs)) as executor:
        list(executor.map(_load, jobs))


@st.fragment
def _tab_fragment(tab_no, body, target_csv, dest_csv):
    _prefetch_tab_sheets(tab_no, target_csv, dest_csv)
    body()


def render_tab_body(mode_key, tab_no, tab, body, target_csv, dest_csv, eager=False):
    """タブの中身を、そのタブの中だけで動き直す部品（st.fragment）として描画する。
    💡 以前は、どこか1か所を操作するたびに、見えていないタブも含めた全タブと
    トップ画面を最初から処理し直していた。
    - タブ内の入力・ボタン操作では、そのタブだけを処理し直す。
      申請・承認などの完了時は、従来通りst.rerun()で画面全体を更新する。
    - まだ開いていないタブは、開かれるまで処理しない（eager=Trueのタブは常に処理する）。
      一度開いたタブは、同じモードにいる間は描画し続ける
      （描画をやめると、入力途中のコメント等が消えてしまうため）。"""
    opened = st.session_state.get("_opened_tabs")
    if not opened or opened[0] != mode_key:
        opened = (mode_key, set())
        st.session_state["_opened_tabs"] = opened
    # 💡 .openが使えない古いStreamlitでは、従来通り全タブを描画する
    if eager or getattr(tab, "open", None) is not False:
        opened[1].add(tab_no)
    if tab_no in opened[1]:
        with tab:
            _tab_fragment(tab_no, body, target_csv, dest_csv)


def rerun_tab():
    """操作したタブの中だけを描画し直す。画面全体の処理中に呼ばれた場合など、
    タブだけの更新ができないときは画面全体を更新する。"""
    try:
        st.rerun(scope="fragment")
    except st.errors.StreamlitAPIException:
        st.rerun()


def get_anthropic_client():
    """Streamlit CloudのSecrets（st.secrets["ANTHROPIC_API_KEY"]）または環境変数
    ANTHROPIC_API_KEY からAPIキーを読み込み、Anthropicクライアントを返す。
    キーが設定されていない・anthropicパッケージが無い場合はNoneを返し、
    呼び出し側でAIチェック機能を静かに無効化できるようにする
    （＝キー未設定でもアプリ全体は今まで通り動く）。"""
    api_key = None
    try:
        api_key = st.secrets.get("ANTHROPIC_API_KEY")
    except Exception:
        pass
    if not api_key:
        api_key = os.environ.get("ANTHROPIC_API_KEY")
    if not api_key:
        return None
    try:
        import anthropic
        return anthropic.Anthropic(api_key=api_key)
    except Exception:
        return None


@st.cache_data(ttl=1800, show_spinner=False)
def ai_check_order_anomaly(cust_code, cust_name, items, past_items_list, _client=None):
    """商品発注の申請内容をAIでチェックし、異常（数量・単価の急激な変化や桁間違いなど）が
    無いかを判定する。
    items: 今回の申請の商品リスト [{"code":..., "qty":..., "price":...}, ...]
    past_items_list: 同じ顧客の過去の発注履歴（新しい順、最大5件）のリスト
    _client: 呼び出し側で既に作成済みのAnthropicクライアント（省略時はここで
      get_anthropic_client()を呼んで作成する）。引数名が"_"で始まるため
      st.cache_dataのキャッシュキーには含まれない（同じ申請内容なら、どの
      クライアントインスタンスで呼んでもキャッシュが共有される）。複数件を
      並列実行する呼び出し側が、st.secrets参照を伴うクライアント作成を
      ワーカースレッドごとに行わずに済むようにするためのもの。
    戻り値: {"checked": bool, "has_anomaly": bool, "reason": str}
    - checked=False（APIキー未設定など）の場合は has_anomaly=False とし、
      これまで通り人がチェックする（AI機能が無効なだけで、動作は変わらない）。
    - APIは呼べたが失敗した場合は、安全側に倒して has_anomaly=True とし、
      必ず人の目を通す（＝エラー時に誤って自動承認しない）。
    st.cache_data で引数の内容（＝申請内容そのもの）ごとに結果をキャッシュする。
    これにより、以前はブラウザを再読み込みするたびに全件AI問い合わせをやり直して
    いたのが、同じ内容なら（TTL 30分の間は）アプリ全体で使い回されるようになり、
    管理職チェック画面を開くたびに数十秒待たされる、という遅さの主因を解消する。"""
    client = _client if _client is not None else get_anthropic_client()
    if client is None:
        return {"checked": False, "has_anomaly": False, "reason": ""}

    prompt = (
        "あなたは配送業務システムの商品発注申請をチェックするアシスタントです。\n"
        "以下の今回の申請内容を、同じ顧客の過去の発注履歴と比較し、"
        "数量や単価に大きな異常（急激な増減、桁の間違いと思われる値など）が無いか確認してください。\n\n"
        f"【今回の申請】\n顧客: {cust_name}（{cust_code}）\n商品: {items}\n\n"
        f"【過去の発注履歴（新しい順、最大5件）】\n{past_items_list}\n\n"
        "異常があれば has_anomaly を true にし、reason に日本語で簡潔な理由（1〜2文）を書いてください。"
        "異常が無ければ has_anomaly は false、reason は空文字にしてください。"
        "過去の履歴が無い場合は、判断材料が無いため has_anomaly は false としてください。"
        "他の説明文は一切含めず、必ず次のJSON形式のみで回答してください:\n"
        '{"has_anomaly": true または false, "reason": "..."}'
    )

    try:
        response = client.messages.create(
            model="claude-sonnet-5",
            max_tokens=300,
            messages=[{"role": "user", "content": prompt}],
        )
        text = response.content[0].text.strip()
        text = re.sub(r"^```(?:json)?|```$", "", text, flags=re.MULTILINE).strip()
        result = json.loads(text)
        return {
            "checked": True,
            "has_anomaly": bool(result.get("has_anomaly")),
            "reason": str(result.get("reason", "")),
        }
    except Exception as e:
        return {
            "checked": True,
            "has_anomaly": True,
            "reason": f"AIチェックでエラーが発生したため、念のため内容をご確認ください（{e}）",
        }


def check_route_roster_match(delivery_date_str, route_code, staff_name):
    """申請のルートコード・納品日・担当者が、ルート担当表（ROUTE_ROSTER_CSV）の
    内容と一致しているかを確認する。
    戻り値: (matched, detail)
    - matched=True: 担当表の記載と一致
    - matched=False: 担当表の記載と食い違っている（＝明確な異常として扱ってよい）
    - matched=None: 担当表が読み込めない／該当する日付や担当者の列が無いなど、
      判定できなかった場合。判定不能なだけなので、呼び出し側では「異常あり」には
      しない（担当表の氏名表記ゆれ等で毎回引っかかってしまうのを避けるため）。
    シートに年の記載が無い（"10/1"のような月日のみ）ため、月日だけで日付を照合する。
    """
    try:
        df = read_csv_cached(ROUTE_ROSTER_CSV, header=None)
    except Exception as e:
        return None, f"担当表の読み込みに失敗しました（{e}）"

    if df.empty or len(df) < 2:
        return None, "担当表にデータがありません"

    header = df.iloc[0]
    staff_col = None
    for col_idx in range(ROUTE_ROSTER_STAFF_COL_START, len(header)):
        name = str(header.iloc[col_idx]).strip() if pd.notna(header.iloc[col_idx]) else ""
        if name and name == str(staff_name).strip():
            staff_col = col_idx
            break
    if staff_col is None:
        return None, f"担当表に「{staff_name}」の列が見つかりません"

    parsed_target = pd.to_datetime(str(delivery_date_str), errors="coerce")
    if pd.isna(parsed_target):
        return None, "納品日の形式を解釈できませんでした"

    for row_idx in range(1, len(df)):
        parsed_row = pd.to_datetime(str(df.iloc[row_idx, 0]), errors="coerce")
        if pd.isna(parsed_row):
            continue
        if (parsed_row.month, parsed_row.day) != (parsed_target.month, parsed_target.day):
            continue

        cell = df.iloc[row_idx, staff_col] if staff_col < df.shape[1] else None
        sheet_route = str(cell).strip() if pd.notna(cell) else ""
        if not sheet_route:
            return False, f"担当表では{staff_name}さんは{delivery_date_str}の割り当てがありません"
        if sheet_route == str(route_code).strip():
            return True, ""
        return False, f"担当表では{delivery_date_str}の{staff_name}さんのルートは「{sheet_route}」です（申請は「{route_code}」）"

    return None, f"担当表に{delivery_date_str}のデータが見つかりません"


def get_route_dates_for_code(route_code):
    """ルート担当表（ROUTE_ROSTER_CSV）から、指定したルートコードが登場する日付を
    すべて探して返す。申請入力時に、ルートコードを入力したら「納品日」「次回訪問日」
    「変更後日付」をプルダウンで選べるようにするために使う。
    ルートは数週間おきに巡回するため、同じコードが複数の日付に登場することがある
    （例: 「14008」が10/1にも10/29にも出てくる）。その場合は見つかった日付を全て返す。
    担当表には月日しか書かれていないため、今日以降で一番近い月日になるよう年を
    補ってから YYYY/MM/DD 形式の文字列にする。
    戻り値: 日付文字列のリスト（古い順）。コード未入力・見つからない・読み込めない
    場合は空リスト（呼び出し側では、空ならプルダウンではなく通常の日付入力に戻す）。"""
    route_code = str(route_code).strip()
    if not route_code:
        return []
    try:
        df = read_csv_cached(ROUTE_ROSTER_CSV, header=None)
    except Exception:
        return []
    if df.empty or len(df) < 2:
        return []

    today = datetime.now(JST).date()
    found_dates = set()

    for row_idx in range(1, len(df)):
        row = df.iloc[row_idx]
        matched = any(
            pd.notna(row.iloc[col_idx]) and str(row.iloc[col_idx]).strip() == route_code
            for col_idx in range(ROUTE_ROSTER_STAFF_COL_START, len(row))
        )
        if not matched:
            continue

        parsed = pd.to_datetime(str(row.iloc[0]), errors="coerce")
        if pd.isna(parsed):
            continue

        # 年の補完：今日より前になってしまう月日は来年扱いにする
        try:
            candidate = date(today.year, parsed.month, parsed.day)
        except ValueError:
            continue
        if candidate < today:
            try:
                candidate = date(today.year + 1, parsed.month, parsed.day)
            except ValueError:
                continue
        found_dates.add(candidate)

    return [d.strftime("%Y/%m/%d") for d in sorted(found_dates)]


def send_staff_comment(mode_name, cust_code, cust_name, applicant, comment, staff_name, extra_recipient=None):
    """業務担当（TAB3）から、差戻しとは別に申請者への連絡コメントを送る。
    差戻しと違って申請のステータスは一切変更せず、共有のSTAFF_COMMENT_SHEETに
    1行追加するだけ（申請者側はメイン画面の通知バッジで気付いて確認する）。
    extra_recipientを指定すると（申請者とは別の宛先として）同じ内容をもう1行追加する。
    💡 管理職が承認した申請について、業務担当からのコメントや差戻しを管理職自身にも
    気付けるようにするために使う（承認者名をextra_recipientとして渡す）。"""
    now_str = datetime.now(JST).strftime("%Y/%m/%d %H:%M:%S")
    full_row = [now_str, mode_name, cust_code, cust_name, applicant, comment, staff_name, "", ""]
    res = post_to_gas({
        "action": "SEND_STAFF_COMMENT",
        "target_sheet_url": STAFF_COMMENT_SHEET_URL,
        "full_row": full_row,
    })

    extra_recipient = str(extra_recipient or "").strip()
    if extra_recipient and extra_recipient != str(applicant).strip():
        extra_row = [now_str, mode_name, cust_code, cust_name, extra_recipient, comment, staff_name, "", ""]
        post_to_gas({
            "action": "SEND_STAFF_COMMENT",
            "target_sheet_url": STAFF_COMMENT_SHEET_URL,
            "full_row": extra_row,
        })

    return res


def get_unconfirmed_staff_comments(user_name):
    """ログイン中のユーザーが申請者になっている、業務担当からの未確認コメントを
    新しい順に返す。戻り値: [{"row_index":..., "timestamp":..., "mode_name":...,
    "cust_code":..., "cust_name":..., "comment":..., "staff_name":...}, ...]"""
    if not user_name or not str(user_name).strip():
        return []
    try:
        df = read_csv_cached(STAFF_COMMENT_CSV, header=None)
    except Exception:
        return []
    if df.empty or len(df) < 2:
        return []

    results = []
    for row_idx in range(1, len(df)):
        row = df.iloc[row_idx]
        if len(row) < 8:
            continue
        row_applicant = str(row.iloc[4]).strip() if pd.notna(row.iloc[4]) else ""
        confirmed = str(row.iloc[7]).strip() if pd.notna(row.iloc[7]) else ""
        if confirmed or row_applicant != str(user_name).strip():
            continue
        results.append({
            "row_index": row_idx + 1,  # header行を含めたシート上の実際の行番号（1始まり）
            "timestamp": str(row.iloc[0]) if pd.notna(row.iloc[0]) else "",
            "mode_name": str(row.iloc[1]) if pd.notna(row.iloc[1]) else "",
            "cust_code": str(row.iloc[2]) if pd.notna(row.iloc[2]) else "",
            "cust_name": str(row.iloc[3]) if pd.notna(row.iloc[3]) else "",
            "comment": str(row.iloc[5]) if pd.notna(row.iloc[5]) else "",
            "staff_name": str(row.iloc[6]) if pd.notna(row.iloc[6]) else "",
        })
    results.reverse()
    return results


def confirm_staff_comment(row_index, row_key="", cust_code=""):
    """業務担当からの連絡コメントを「確認済み」にする。
    💡 row_key（A列のタイムスタンプ）・cust_code も送り、GAS側でシートの非表示行・
    フィルタによる行ズレを検出・補正できるようにする。"""
    now_str = datetime.now(JST).strftime("%Y/%m/%d %H:%M:%S")
    return post_to_gas({
        "action": "CONFIRM_STAFF_COMMENT",
        "target_sheet_url": STAFF_COMMENT_SHEET_URL,
        "row_index": row_index,
        "row_key": row_key,
        "cust_code": cust_code,
        "confirmed_time": now_str,
    })


def _fetch_csv_or_none(csv_url):
    """mode_has_pending_work / get_pending_modes 用のCSV読み込み。
    💡 read_csv_cached と同じキャッシュ（同じ関数・同じ引数）を使うことで、承認・
    チェック・印刷などの操作後に clear_sheet_cache() が呼ばれれば、この関数の
    結果も自動的に最新化されるようにしている。
    以前はこの関数専用に別のキャッシュ（60秒）を持っていたため、TAB4でチェックを
    完了した直後でも、メインメニューの「未チェックあり」の赤枠が最大60秒古いままの
    データを見て表示され続けてしまう不具合があった。
    読み込みエラー時はNoneを返す（呼び出し側は「そちら側は判定不能＝処理待ちなし扱い」にする）。"""
    try:
        return read_csv_cached(csv_url)
    except Exception:
        return None


def _pending_reasons_from_dfs(df_t, df_d, status_col, check_col, print_col, applicant_col=1, *, user_role="", user_name=""):
    """あるモード（商品発注／ルート変更／単発ルート変更／納品数量変更／客中残訂正／契約内容変更）に、
    ログイン中のユーザー自身が対応すべき「対応待ち」のデータが残っているかどうかを、既に
    読み込み済みのDataFrameから判定する（メンテナンス業務トップのボタンの赤枠表示用）。
    💡 以前は会社全体のデータを見て、誰の・どの担当範囲の対応待ちでも無条件に赤枠にしていた
    （自分の管轄外の対応待ちでも赤枠が点いてしまっていた）。これを、対応待ちの種類ごとに
    「本来それに対応すべき人」にだけ赤枠が見えるよう絞り込む：
    - 差戻し（要再修正・再申請）：その申請の担当者（申請者）本人のみ（権限0含め例外なし。
      差戻し修正タブ自体が常に申請者本人のみに絞り込んで表示するため、ここで権限0を
      例外にすると「バナーは出るのに該当タブには何も無い」という不一致が起きる）
    - 申請中（要承認）：管理職（権限0・1）のみ
    - 承認済みだが未転記（要業務転記）／チェック未完了（要チェック）／
      チェック済みだが未印刷（要印刷）：業務担当（権限0・3）のみ
    💡 「ボタンが赤いのに、見ているTABには何も残っていない」という混乱が繰り返し起きたため、
    単純なTrue/Falseではなく、どの種類が・何件該当したかのリストを返すようにしている
    （例: ["差戻し1件", "未チェック2件"]）。空リスト＝対応待ちなし。
    読み込みエラー（df=None）時は「処理待ちなし」扱いとする（ボタン表示のためだけにトップ画面全体が
    落ちないようにするため）。"""
    role = str(user_role).strip()
    if role.endswith(".0"):
        role = role[:-2]
    is_manager = role in {"0", "1"}
    is_operator = role in {"0", "3"}
    my_name = str(user_name).strip()

    reasons = []

    try:
        if df_t is not None and not df_t.empty and len(df_t.columns) > status_col:
            status_series = df_t.iloc[:, status_col].astype(str).str.strip()

            # 💡 差戻しは権限0（全権限）でも「自分が申請したものだけ」に絞る。
            # 以前はis_all（権限0）のときだけ申請者を問わず全社分の件数をそのまま
            # 数えていたため、他の人が申請して差し戻された件数までトップ画面の
            # バナーに出てしまい、「差戻しがあると言われたのに、該当モードを開いても
            # 何も表示されない（＝自分の申請ではないので差戻し修正タブには出ない）」
            # という混乱の原因になっていた。差戻し修正タブ自体が常に申請者本人のみに
            # 絞り込んでいる（route_view.py等）ため、バナー側もそれに合わせる。
            if my_name and len(df_t.columns) > applicant_col:
                applicant_series = df_t.iloc[:, applicant_col].astype(str).str.strip()
                my_rejected = (status_series == "差戻し") & (applicant_series == my_name)
                cnt = int(my_rejected.sum())
                if cnt:
                    reasons.append(f"差戻し{cnt}件")

            if is_manager:
                cnt = int((status_series == "申請中").sum())
                if cnt:
                    reasons.append(f"承認待ち{cnt}件")

            if is_operator:
                pending_transfer = (
                    (~df_t.iloc[:, status_col].isna()) &
                    (~status_series.isin(["", "申請中", "差戻し", "削除", "業務転記済", "nan"]))
                    & (~self_approval_hidden_mask(df_t, status_col))
                )
                cnt = int(pending_transfer.sum())
                if cnt:
                    reasons.append(f"転記待ち{cnt}件")
    except Exception:
        pass

    try:
        if is_operator and df_d is not None and not df_d.empty:
            if len(df_d.columns) > check_col:
                unchecked = df_d.iloc[:, check_col].fillna("").astype(str).str.strip() == ""
                cnt = int(unchecked.sum())
                if cnt:
                    reasons.append(f"未チェック{cnt}件")
            if len(df_d.columns) > print_col and len(df_d.columns) > check_col:
                checked = df_d.iloc[:, check_col].fillna("").astype(str).str.strip() != ""
                not_printed = df_d.iloc[:, print_col].fillna("").astype(str).str.strip() == ""
                cnt = int((checked & not_printed).sum())
                if cnt:
                    reasons.append(f"未印刷{cnt}件")
    except Exception:
        pass

    return reasons


def _pending_flag_from_dfs(df_t, df_d, status_col, check_col, print_col, applicant_col=1, *, user_role="", user_name=""):
    """_pending_reasons_from_dfsの真偽値版（理由の内訳までは不要な呼び出し元用）。"""
    return bool(_pending_reasons_from_dfs(
        df_t, df_d, status_col, check_col, print_col, applicant_col,
        user_role=user_role, user_name=user_name,
    ))


# 理由の文言（_pending_reasons_from_dfsが返す文字列の先頭）と、タブ見出しの色分け
# （render_tab_header_pending_css）を揃えた対応表。
PENDING_REASON_COLORS = [
    ("差戻し", "#e53935"),
    ("承認待ち", "#f1c40f"),
    ("転記待ち", "#22c55e"),
    ("未チェック", "#e53935"),
    ("未印刷", "#ec4899"),
]

# 💡 9モード共通のタブ見出し文言（各view内の*_tab_all_labelsと同じ内容）。
# メンテナンス業務トップの見出し横に「今開いているタブの種類」を表示するため、
# st.tabs()のkeyをこの文字列で統一し（9モードのうち実際に描画されるのは常に1つだけ
# なので、同じkeyを使い回しても衝突しない）、選択中のタブ名を
# st.session_state[BUSINESS_TAB_KEY] から直接読み取れるようにしている。
# st.tabs()のkey／on_changeによる状態追跡は比較的新しいStreamlitの機能のため、
# 古いバージョンでは使えない可能性がある点に注意。
BUSINESS_TAB_KEY = "biz_tab_selected_label"
BUSINESS_TAB_LABELS = [
    "📝 メンテナンス / 差戻し修正",
    "🔍 管理職チェック",
    "🚚 業務担当メンテナンス処理",
    "✅ メンテナンスチェック画面",
    "🖨️ 加盟店別 印刷",
    "🔍 過去の申請検索",
]


def pending_reason_color(reasons):
    """get_pending_modes()が返す理由リスト（例: ["差戻し1件", "未チェック2件"]）のうち、
    最も優先度の高い種類（差戻し＞承認待ち＞転記待ち＞未チェック＞未印刷の順。
    ワークフロー上、上流の未処理ほど先に解消すべきものとして優先している）の色を返す。
    メインメニューのモードボタンは1色しか枠を付けられないため、どれか1つに決める必要が
    あり、タブ見出しの色分け（render_tab_header_pending_css）と対応させている。
    reasonsが空、または知らない文言の場合は無難に既存の赤を返す。"""
    for reason in reasons:
        for prefix, color in PENDING_REASON_COLORS:
            if reason.startswith(prefix):
                return color
    return "#e53935"


def mode_has_pending_work(target_csv, dest_csv, status_col, check_col, print_col, applicant_col=1):
    """1モード分だけ対応待み判定が欲しい場合の単体版（内部は_fetch_csv_or_none/
    _pending_flag_from_dfsと共通）。9モードまとめて判定する場合はget_pending_modes()を使うこと。
    ログイン中のユーザー（st.session_state の user_role / user_name）を基準に絞り込む。"""
    df_t = _fetch_csv_or_none(target_csv)
    df_d = _fetch_csv_or_none(dest_csv)
    return _pending_flag_from_dfs(
        df_t, df_d, status_col, check_col, print_col, applicant_col,
        user_role=st.session_state.get("user_role", ""),
        user_name=st.session_state.get("user_name", ""),
    )


def render_section_pending_banner(label, count):
    """業務担当・全権限（権限0・3）向け：今開いているセクション（メンテナンス処理／
    メンテナンスチェック／印刷のいずれか）自身に未処理が残っている場合だけ、その場に
    赤枠で件数を表示する。
    💡 以前はメンテナンス業務トップ画面に3セクション分をまとめて表示していたが、
    「このセクションを開いているのに関係ない他のセクションの赤枠まで出る」のが
    分かりにくいという要望を受け、各セクション（TAB3・4・5）自身の中で、
    そのセクション自身の未処理件数だけを表示する方式に変更した。
    TAB3・4・5は元々tab_visible()で権限0・3にしか表示されないため、ここでは
    追加の権限チェックは行わない。呼び出し側がそのタブの本体から、既に読み込み・
    フィルタ済みのデータの件数を渡すだけでよい。"""
    if count <= 0:
        return
    st.markdown(
        f"<div style='border:3px solid #e53935;border-radius:10px;padding:8px 14px;"
        f"background:#fff5f5;margin-bottom:12px;color:#b91c1c;font-weight:600;'>"
        f"🔴 {label}で未処理が{count}件あります</div>",
        unsafe_allow_html=True,
    )


def render_top_rejection_alerts(mode_defs, pending_modes):
    """メンテナンス業務トップ画面の一番上に、差戻しに関するアラートを表示する。
    ①申請者本人向け：get_pending_modes()の結果（pending_modes）から「差戻し」の
      理由があるモードを抜き出して表示する。これはSTAFF_COMMENT_SHEETの通知と違い
      「確認しました」で消せるものではなく、申請者が実際に再申請・取り下げを行って
      元データ（TARGET_SHEET）側の差戻しが解消されるまでずっと表示され続ける
      （ユーザーが望む「未処理の間は出続けるアラート」そのもの）。
    ②管理職向け：自分が承認した申請が、業務担当への差戻しやメンテナンスチェックでの
      差戻しになったときのお知らせ。既存のSTAFF_COMMENT_SHEET通知の仕組み（コメント文に
      必ず「差戻し」という文言が入る）を利用し、通常の業務連絡コメントと区別して
      ここにまとめて表示する（確認ボタンを押すまで表示され続ける）。"""
    mode_label = {mk: label for mk, label, *_rest in mode_defs}

    # 💡 get_pending_modes()は辞書を返す仕様だが、呼び出し元のテスト等で簡易的に
    #    set()等が渡されることがあるため、辞書以外は「対応待ちなし」として安全に扱う。
    my_rejection_items = [
        f"{mode_label.get(mk, mk)}（{reason}）"
        for mk, reasons in (pending_modes.items() if isinstance(pending_modes, dict) else [])
        for reason in reasons
        if reason.startswith("差戻し")
    ]
    if my_rejection_items:
        st.markdown(
            "<div style='border:3px solid #e53935;border-radius:10px;padding:10px 16px;"
            "background:#fff5f5;margin-bottom:12px;color:#b91c1c;font-weight:700;'>"
            f"⚠️ 差戻しされた申請があります：{'、'.join(my_rejection_items)}　"
            "該当するモードを開いて再申請・修正してください。</div>",
            unsafe_allow_html=True,
        )

    user_name = str(st.session_state.get("user_name", "")).strip()
    mgr_notices = []
    if user_name:
        mgr_notices = [c for c in get_unconfirmed_staff_comments(user_name) if "差戻し" in c["comment"]]
        if mgr_notices:
            with st.container(border=True):
                st.markdown(
                    f"<div style='color:#b91c1c;font-weight:700;'>"
                    f"⚠️ 自分が承認した申請が差戻しになりました（{len(mgr_notices)}件）</div>",
                    unsafe_allow_html=True,
                )
                for _c in mgr_notices:
                    st.write(f"**{_c['mode_name']}** ｜ {_c['cust_name']}（{_c['cust_code']}） ｜ {_c['timestamp']}")
                    st.caption(f"{_c['staff_name']}より")
                    st.write(_c["comment"])
                    if st.button("✅ 確認しました", key=f"confirm_mgr_rejection_{_c['row_index']}"):
                        _res = confirm_staff_comment(_c["row_index"], _c.get("timestamp", ""), _c.get("cust_code", ""))
                        if _res.get("status") == "success":
                            st.toast("確認しました！", icon="✅")
                            time.sleep(1)
                            st.rerun()
                        else:
                            st.error(f"確認処理に失敗しました: {_res.get('message')}")

    if my_rejection_items or mgr_notices:
        st.write("---")


def render_internal_note(note):
    """管理職・業務担当が残した内部連絡事項（approval_comment列）をTAB3・4・5の
    画面に表示する。申請者・加盟店向けの印刷（TAB5の印刷シート反映）には一切
    含めない、あくまで社内確認用の表示。"""
    note = str(note or "").strip()
    if not note:
        return
    st.info(f"📝 管理職・業務担当からの連絡事項（社内確認用・印刷には反映されません）\n\n{note}")


def handle_tab4_reject(
    row, row_id, reject_target, reject_reason, checker_name,
    col, target_sheet_csv, target_sheet_url, dest_sheet_url,
    reopen_action, applicant_reject_action, update_check_action,
    mode_name=None,
):
    """TAB4（メンテナンスチェック画面）の「↩️ 指定先へ差戻し」共通処理。
    以前はボタンを押してもトーストが出るだけで実際には何も更新されず、
    差戻しが機能していなかった（データが一切書き込まれていなかった）ため追加。

    reject_target が「業務担当」の場合：TARGET_SHEET側の元の申請行を探し、
    ステータスを転記前の承認済み状態に戻す（status_sign列に元の承認者名を
    書き戻す）ことで、TAB3（業務担当メンテナンス処理）に再び表示されるように
    する。差戻し理由はapproval_comment列（render_internal_noteで表示する社内連絡
    事項欄・印刷には含まれない）に追記する。

    reject_target が「申請者」の場合：TAB2の差戻しと同じ要領で、TARGET_SHEET側を
    status_sign="差戻し"・rejector_name・reject_date付きで更新し、TAB1（差戻し
    一覧）に表示されるようにする。

    いずれの場合もDEST_SHEET側の該当行はチェック済み扱い（check_time/check_user）
    にして、TAB4の未チェック一覧から外す。

    col: cust_code/timestamp/comment/status_sign/approval_time/approval_comment/
         rejector_name/reject_date/check_time/check_userの各列番号を持つdict。

    戻り値: (success: bool, message: str)
    """
    now_str = datetime.now(JST).strftime("%Y/%m/%d %H:%M:%S")

    def _v(col_key, r=row):
        i = col[col_key]
        return str(r.iloc[i]) if len(r) > i and pd.notna(r.iloc[i]) else ""

    cust_code = _v("cust_code")
    timestamp = _v("timestamp")

    df_target = read_csv_cached(target_sheet_csv)
    if df_target.empty or len(df_target.columns) <= col["status_sign"]:
        return False, "元データ（スタッフ用シート）が見つかりませんでした。"

    match_mask = (
        (df_target.iloc[:, col["cust_code"]].astype(str).str.strip() == cust_code) &
        (df_target.iloc[:, col["timestamp"]].astype(str).str.strip() == timestamp) &
        (df_target.iloc[:, col["status_sign"]].astype(str).str.strip() == "業務転記済")
    )
    matched = df_target[match_mask]
    if matched.empty:
        return False, "差戻し先の元データ（スタッフ用シート側の申請行）が見つかりませんでした。別の担当者が既に処理した可能性があります。"

    target_idx = matched.index[0]
    target_row_id = target_idx + 2
    target_row = matched.iloc[0]

    base_width = col["reject_date"] + 1
    base_row = [
        "" if pd.isna(target_row.iloc[i]) else str(target_row.iloc[i])
        for i in range(min(base_width, len(target_row)))
    ]
    while len(base_row) < base_width:
        base_row.append("")

    note = f"⚠️ メンテナンスチェックからの差戻し理由: {reject_reason}"

    if reject_target == "業務担当":
        # 💡 TARGET_SHEET側のstatus_signは転記時に既に「業務転記済」へ上書きされているため、
        #    元の承認者名はDEST_SHEET側（＝この関数に渡されたrow）のstatus_signから取る。
        #    差戻し理由はapproval_comment列に追記する（comment列は印刷の「特記事項」に
        #    使われるため、社内向けの差戻し理由を印刷に出さないよう分けている）。
        mgr_name_val = _v("status_sign")
        orig_note = base_row[col["approval_comment"]] if col["approval_comment"] < len(base_row) else ""
        base_row[col["approval_comment"]] = f"{orig_note}\n{note}" if orig_note.strip() else note
        base_row[col["status_sign"]] = mgr_name_val
        action = reopen_action
    else:
        base_row[col["status_sign"]] = "差戻し"
        base_row[col["approval_time"]] = now_str
        base_row[col["approval_comment"]] = reject_reason
        base_row[col["rejector_name"]] = checker_name
        base_row[col["reject_date"]] = now_str
        action = applicant_reject_action

    payload = {
        "action": action,
        "target_sheet_url": target_sheet_url,
        "row_index": target_row_id,
        "updated_row": base_row,
    }
    res = post_to_gas(payload)
    if res.get("status") != "success":
        return False, f"差戻し失敗（元データの更新）: {res.get('message')}"

    check_row = ["" if pd.isna(row.iloc[i]) else str(row.iloc[i]) for i in range(len(row))]
    while len(check_row) < col["print_time"] + 1:
        check_row.append("")
    check_row[col["check_time"]] = now_str
    check_row[col["check_user"]] = f"↩️ 差戻し（{reject_target}）: {reject_reason}"
    # 💡 この行はここで役目を終える（業務担当へ戻した場合は再度転記され、申請者へ
    #    戻した場合は再申請されるため、別の新しい行がこの先できる）。
    #    check_timeだけ埋めてもTAB5の印刷対象（チェック済み・未印刷）の条件に
    #    一致してしまい、後で再転記された本物の行と一緒に同じ顧客が印刷画面に
    #    2件表示される不具合があったため、print_timeにも印刷対象外である旨の
    #    印を付けて、TAB5の「未印刷」一覧から確実に除外する。
    check_row[col["print_time"]] = f"（差戻し済みのため印刷対象外・{now_str}）"

    check_payload = {
        "action": update_check_action,
        "target_sheet_url": dest_sheet_url,
        "row_index": row_id,
        "updated_row": check_row,
    }
    check_res = post_to_gas(check_payload)
    if check_res.get("status") != "success":
        return False, f"差戻し失敗（チェック画面側の更新）: {check_res.get('message')}"

    # 💡 自分（管理職）が承認した申請が差戻しになったことに気付けるよう、承認者にも通知する。
    mgr_name_val = _v("status_sign")
    if mode_name and mgr_name_val and mgr_name_val != checker_name:
        send_staff_comment(
            mode_name=mode_name,
            cust_code=cust_code, cust_name=_v("cust_name"),
            applicant=mgr_name_val,
            comment=f"【{reject_target}への差戻し】{reject_reason}",
            staff_name=checker_name,
        )

    # 💡 申請者本人への差戻しの場合は、申請者自身にも気付けるよう通知する
    # （以前は承認者には通知が届いても、申請者自身は画面を開いて確認しない
    # 限り気付けなかった）。
    if mode_name and reject_target == "申請者":
        applicant_idx = col.get("applicant")
        applicant_name = (
            str(target_row.iloc[applicant_idx])
            if applicant_idx is not None and applicant_idx < len(target_row) and pd.notna(target_row.iloc[applicant_idx])
            else ""
        ).strip()
        if applicant_name:
            send_staff_comment(
                mode_name=mode_name,
                cust_code=cust_code, cust_name=_v("cust_name"),
                applicant=applicant_name,
                comment=f"【メンテナンスチェックによる差戻し】{reject_reason}",
                staff_name=checker_name,
            )

    return True, f"【{reject_target}】へ差戻しを行いました（理由: {reject_reason}）"


def _safe_col_series(df, col_idx):
    """dfのcol_idx列目をSeriesとして返すが、CSVの末尾の列が全行空欄だと
    Googleスプレッドシートの書き出し（gviz/tq）側でその列ごと省略され、
    df.columnsがcol_idxまで届かないことがある。その場合は全行空文字列として
    扱う（＝「全員まだ未処理」として扱う。実際その通りであることが多い）。
    💡 これが無いと、例えば商品発注でまだ誰もチェックしていない転記データ
    しか無いとき、check_time列自体がCSVから丸ごと消えて
    len(df.columns)<=col["check_time"]になり、TAB3の「転記済み一覧」が
    0件ですらなく、セクションごと出てこなくなる不具合が起きる。"""
    if len(df.columns) > col_idx:
        # 💡 空欄セルはCSV読み込み時にNaNになる。fillna("")を先にかけないと
        # astype(str)で文字列"nan"になってしまい、== ""判定に一致せず
        # 「未チェック」が「チェック済み」として誤判定されてしまう。
        return df.iloc[:, col_idx].fillna("").astype(str).str.strip()
    return pd.Series([""] * len(df), index=df.index)


def _today_jst_str():
    """JSTでの「今日」の日付文字列（YYYY/MM/DD）を返す。
    各タイムスタンプ列は常にYYYY/MM/DD HH:MM:SS形式で保存されているため、
    この文字列で前方一致させれば「当日処理したものだけ」に絞り込める。"""
    return datetime.now(JST).strftime("%Y/%m/%d")


SELF_APPROVAL_RELEASE_HOUR = 17


def self_approval_hidden_mask(df, status_col):
    """「権限者本人の申請（再申請）のため管理職チェック不要」で自動承認された行のうち、
    業務担当（TAB3）にまだ見せない行をTrueにしたマスクを返す。
    💡 権限者本人の申請は送信した瞬間に承認済みになるため、日中に業務担当の画面へ
       すぐ出てしまっていた。通常の申請（管理職が夕方に承認）と同じく、
       承認日の17時以降に業務担当に見えるようにする（17時以降の申請はすぐ見える）。
    承認日時・承認コメント列は、全モード共通でstatus_signの次・その次の列。"""
    try:
        if df is None or df.empty or len(df.columns) <= status_col + 2:
            return pd.Series([False] * (0 if df is None else len(df)), index=None if df is None else df.index)
        note = df.iloc[:, status_col + 2].fillna("").astype(str)
        is_self = note.str.contains("管理職チェック不要", regex=False)
        if not is_self.any():
            return pd.Series([False] * len(df), index=df.index)
        appr = pd.to_datetime(
            df.iloc[:, status_col + 1].fillna("").astype(str).str.strip(),
            format="%Y/%m/%d %H:%M:%S", errors="coerce",
        )
        release = appr.dt.normalize() + pd.Timedelta(hours=SELF_APPROVAL_RELEASE_HOUR)
        release = release.where(appr < release, appr)
        now = pd.Timestamp(datetime.now(JST).replace(tzinfo=None))
        return (is_self & appr.notna() & (now < release)).fillna(False)
    except Exception:
        return pd.Series([False] * len(df), index=df.index)


def is_already_transferred(dest_sheet_csv, col, cust_code, timestamp):
    """TAB3「📋 別シートへ出力・転記」の二重クリックや、複数の業務担当が同じ
    承認済み申請をほぼ同時に開いて転記した場合に、DEST_SHEET側へ同じ申請
    （顧客コード＋タイムスタンプの組み合わせ）が重複して追加（appendRow）
    されるのを防ぐための事前チェック。転記直前に最新のDEST_SHEETを読み直し、
    一致する行が既にあればTrueを返す（＝転記を中止させる）。
    💡 印刷画面で同じ顧客が複数スロットに表示される不具合の実例があり、
    原因はDEST_SHEET側の重複行だった。GAS側のappendRowは重複チェックを
    しないため、アプリ側で転記前に止める必要がある。"""
    try:
        df = read_csv_cached(dest_sheet_csv)
    except Exception:
        return False
    if df.empty:
        return False
    cust_code_series = _safe_col_series(df, col["cust_code"])
    timestamp_series = _safe_col_series(df, col["timestamp"])
    matched = df[
        (cust_code_series == str(cust_code).strip()) &
        (timestamp_series == str(timestamp).strip())
    ]
    return not matched.empty


def find_already_transferred_row_id(dest_sheet_csv, col, cust_code, timestamp):
    """is_already_transferred()と同じ条件（顧客コード＋タイムスタンプ）でDEST_SHEET側を
    検索し、一致した行の実際のシート行番号（1始まり）を返す。一致しなければNone。
    is_already_transferred()は真偽値しか返さないため、重複検出時に「上書きして終了」
    （render_duplicate_transfer_guard参照）で上書き対象を特定するためにこちらを使う。"""
    try:
        df = read_csv_cached(dest_sheet_csv)
    except Exception:
        return None
    if df.empty:
        return None
    cust_code_series = _safe_col_series(df, col["cust_code"])
    timestamp_series = _safe_col_series(df, col["timestamp"])
    matched = df[
        (cust_code_series == str(cust_code).strip()) &
        (timestamp_series == str(timestamp).strip())
    ]
    if matched.empty:
        return None
    return int(matched.index[0]) + 2


def render_duplicate_transfer_guard(
    session_key, row, row_id, col, target_sheet_url, approve_action,
    dest_sheet_url=None, update_check_action=None,
):
    """TAB3でis_already_transferred()が「転記済み」と検出した直後に呼ぶ。
    以前は「🗑️ 重複のため破棄して終了」で中止するだけだったが、業務担当が
    「内容を直してから再度転記しようとしたら、もう転記済みだった」というケースにも
    対応できるよう、「📝 既存データを上書きして終了」も選択肢として表示する。
    - 破棄：実際の転記（DEST_SHEETへの追加）は行わず、TARGET_SHEET側のstatus_signだけ
      「業務転記済」に書き換えて一覧から外す（他の列は一切変更しない＝既に転記されている
      本物のデータには触れない）。
    - 上書き：DEST_SHEET側の既存行（重複と判定された行）を、今回送信しようとした内容で
      丸ごと上書きしたうえで、TARGET_SHEET側のstatus_signも「業務転記済」に書き換える。
    上書きを使うには、呼び出し側が重複を検出した時点で、session_state[session_key]=True
    に加えて以下もセットしておく必要がある（この関数自身では計算できないため）：
      st.session_state[f"{session_key}_destrow"]      … DEST_SHEET上の上書き対象行番号
      st.session_state[f"{session_key}_transferrow"]  … 上書きする内容（transfer_row）
    またdest_sheet_url・update_check_action（UPDATE_◯◯_CHECK系のアクション名。DEST_SHEET
    の指定行をupdated_rowで丸ごと上書きする、TAB4で使っているのと同じGAS側の処理を流用する）
    も渡す必要がある。どれか欠けている場合は上書きボタンを出さず、従来通り破棄のみにする。
    呼び出し側は、重複を検出した時点でst.session_state[session_key]=Trueを
    セットしてからst.rerun()すること（st.form内のボタンから、form外に置く
    このボタンを次の描画で出すため）。"""
    if not st.session_state.get(session_key):
        return

    dest_row_id = st.session_state.get(f"{session_key}_destrow")
    transfer_row = st.session_state.get(f"{session_key}_transferrow")
    can_overwrite = bool(dest_sheet_url and update_check_action and dest_row_id and transfer_row is not None)

    def _clear_pending():
        st.session_state.pop(session_key, None)
        st.session_state.pop(f"{session_key}_destrow", None)
        st.session_state.pop(f"{session_key}_transferrow", None)

    if can_overwrite:
        st.warning("⚠️ この申請はすでに業務担当へ転記済みです。画面を更新するか、重複のため破棄するか、最新の内容で上書きしてこの申請を終了できます。")
    else:
        st.warning("⚠️ この申請はすでに業務担当へ転記済みです。画面を更新するか、重複のため破棄してこの申請を終了できます。")

    if can_overwrite:
        col_discard, col_overwrite = st.columns(2)
    else:
        col_discard, col_overwrite = st.container(), None

    if col_discard.button(
        "🗑️ 重複のため破棄して終了（転記は行いません）", key=f"{session_key}_btn",
        use_container_width=can_overwrite,
    ):
        updated_row = ["" if pd.isna(v) else str(v) for v in row]
        while len(updated_row) < col["status_sign"] + 1:
            updated_row.append("")
        updated_row[col["status_sign"]] = "業務転記済"
        res = post_to_gas({
            "action": approve_action,
            "target_sheet_url": target_sheet_url,
            "row_index": row_id,
            "updated_row": updated_row,
        })
        if res.get("status") == "success":
            _clear_pending()
            clear_sheet_cache()
            st.toast("重複していたため、転記せずにこの申請を終了しました。", icon="🗑️")
            time.sleep(1)
            st.rerun()
        else:
            st.error(f"処理に失敗しました: {res.get('message')}")

    if can_overwrite and col_overwrite.button(
        "📝 既存データを上書きして終了（再転記）", key=f"{session_key}_overwrite_btn",
        use_container_width=True,
    ):
        # 💡 上書き対象のDEST_SHEET行は「差戻しで一度チェック済み扱いになった古い行」の
        #    ことが多く、check_time/check_user/print_time（チェック日時・チェック者・印刷日時）
        #    に前回サイクルの値が残っている。transfer_rowは通常の新規appendRow用に作られて
        #    おり、これらの列までは含まない（モードによってはcheck_timeすら含まない）ため、
        #    そのままsetValuesで上書きすると末尾の古い値が消えずに残ってしまい、せっかく
        #    内容を上書きしても「チェック済み／印刷対象外」のまま扱われ、メンテナンス
        #    チェック（TAB4）の未チェック一覧に出てこなくなる。print_time列までを明示的に
        #    空欄で埋めてから上書きすることで、再チェック・再印刷の対象に正しく戻す。
        overwrite_row = list(transfer_row)
        pad_to = col.get("print_time")
        if pad_to is not None:
            while len(overwrite_row) <= pad_to:
                overwrite_row.append("")
        res1 = post_to_gas({
            "action": update_check_action,
            "target_sheet_url": dest_sheet_url,
            "row_index": dest_row_id,
            "updated_row": overwrite_row,
        })
        if res1.get("status") != "success":
            st.error(f"上書きに失敗しました: {res1.get('message')}")
        else:
            updated_row = ["" if pd.isna(v) else str(v) for v in row]
            while len(updated_row) < col["status_sign"] + 1:
                updated_row.append("")
            updated_row[col["status_sign"]] = "業務転記済"
            res2 = post_to_gas({
                "action": approve_action,
                "target_sheet_url": target_sheet_url,
                "row_index": row_id,
                "updated_row": updated_row,
            })
            if res2.get("status") == "success":
                _clear_pending()
                clear_sheet_cache()
                st.toast("既存データを上書きして転記を完了しました。", icon="📝")
                time.sleep(1)
                st.rerun()
            else:
                st.error(f"処理に失敗しました: {res2.get('message')}")


def handle_tab2_cancel_approval(row, row_id, col, target_sheet_url, resubmit_action):
    """管理職が自分の承認を取り消し、申請中の状態に戻す（TAB2用）。
    承認時刻・承認コメントもクリアし、TAB1の差戻し一覧には出さない
    （rejector_name・reject_dateも空にする＝差戻しではなく取り消しのため）。"""
    base_width = col["reject_date"] + 1
    base_row = [
        "" if pd.isna(row.iloc[i]) else str(row.iloc[i])
        for i in range(min(base_width, len(row)))
    ]
    while len(base_row) < base_width:
        base_row.append("")

    base_row[col["status_sign"]] = "申請中"
    base_row[col["approval_time"]] = ""
    base_row[col["approval_comment"]] = ""
    base_row[col["rejector_name"]] = ""
    base_row[col["reject_date"]] = ""

    payload = {
        "action": resubmit_action,
        "target_sheet_url": target_sheet_url,
        "row_index": row_id,
        "updated_row": base_row,
    }
    return post_to_gas(payload)


def render_tab2_own_approvals_section(mode_name, col, target_sheet_csv, target_sheet_url, resubmit_action):
    """TAB2（管理職チェック）に、承認済み・まだ業務担当に転記されていない申請の
    一覧を表示し、「承認を取り消す」ボタンでいつでも申請中に戻せるようにする。
    💡 以前は「自分が承認したもの」だけに絞っていたが、他の管理職が承認した
    ものでも、次のセクション（TAB3の転記）がまだ終わっていなければ、ここから
    誰でも取り消せるように変更した（承認者名は一覧に表示して分かるようにする）。"""
    user_name = str(st.session_state.get("user_name", "")).strip()
    if not user_name:
        return
    try:
        df = read_csv_cached(target_sheet_csv)
    except Exception:
        return
    if df.empty:
        return

    status_series = _safe_col_series(df, col["status_sign"])
    approval_time_series = _safe_col_series(df, col["approval_time"])
    # TAB3の承認済み一覧（approved_df）と同じ判定条件＝「申請中・差戻し・削除・
    # 業務転記済・空」のいずれでもない＝承認済みでまだ転記されていない状態。
    # 💡 取り消しは当日処理したものだけに限定する（日をまたいだ古い承認を
    # 誤って取り消してしまう事故を防ぐため）。
    pending_df = df[
        (~status_series.isin(["", "申請中", "差戻し", "削除", "業務転記済", "nan"])) &
        (approval_time_series.str.startswith(_today_jst_str()))
    ]

    # 💡 以前は対象が0件のときセクションごと何も表示しなかったため、「そもそも機能が
    #    存在しない」ように見えてしまっていた。0件でも見出し自体は必ず表示する。
    with st.expander(f"📋 承認済みの申請（転記待ち・{len(pending_df)}件）"):
        if pending_df.empty:
            st.caption("現在、転記待ちの承認済み申請はありません。")
        # 💡 業務担当が転記（次のセクションでの処理）を終えると、この行はstatus_signが
        #    「業務転記済」に変わってpending_dfの対象から自動的に外れるため、検索範囲も
        #    自然に「まだ転記されていないもの」だけに限定される。
        search_kw = st.text_input(
            "🔍 顧客名・顧客コードで検索", key=f"tab2_search_{mode_name}",
            placeholder="検索したい顧客名または顧客コードを入力",
        ).strip()
        if search_kw:
            name_series = pending_df.iloc[:, col["cust_name"]].astype(str)
            code_series = pending_df.iloc[:, col["cust_code"]].astype(str)
            pending_df = pending_df[
                name_series.str.contains(search_kw, case=False, na=False) |
                code_series.str.contains(search_kw, case=False, na=False)
            ]
            if pending_df.empty:
                st.info("該当する申請が見つかりませんでした。")

        for idx, row in pending_df.iloc[::-1].iterrows():
            row_id = idx + 2

            def _v(col_key, r=row):
                i = col[col_key]
                return str(r.iloc[i]) if len(r) > i and pd.notna(r.iloc[i]) else ""

            c1, c2 = st.columns([4, 1])
            c1.write(f"**{_v('cust_name')}**（{_v('cust_code')}） ｜ 承認者: {_v('status_sign')} ｜ 承認日時: {_v('approval_time')}")
            if c2.button("🗑️ 承認を取り消す", key=f"cancel_approval_{mode_name}_{row_id}"):
                res = handle_tab2_cancel_approval(row, row_id, col, target_sheet_url, resubmit_action)
                if res.get("status") == "success":
                    clear_sheet_cache(target_sheet_csv)
                    st.toast("承認を取り消し、申請中に戻しました。", icon="🗑️")
                    time.sleep(1)
                    st.rerun()
                else:
                    st.error(f"取り消しに失敗しました: {res.get('message')}")


def render_tab2_notifications_section(mode_name):
    """TAB2（管理職チェック）に、自分が承認した申請について業務担当から届いた
    コメントや、メンテナンスチェックでの差戻しの通知を一覧表示する。"""
    user_name = str(st.session_state.get("user_name", "")).strip()
    if not user_name:
        return
    comments = [c for c in get_unconfirmed_staff_comments(user_name) if c["mode_name"] == mode_name]
    if not comments:
        return

    st.markdown(
        f"<div style='border:3px solid #f1c40f;border-radius:10px;padding:8px 14px;"
        f"background:#fffbea;margin-bottom:12px;color:#92700a;font-weight:600;'>"
        f"🔔 自分が承認した申請について、業務担当からの未確認コメント・差戻しが{len(comments)}件あります</div>",
        unsafe_allow_html=True,
    )
    with st.expander(f"🔔 業務担当からの通知（{len(comments)}件）", expanded=True):
        for c in comments:
            with st.container(border=True):
                st.write(f"**{c['cust_name']}**（{c['cust_code']}） ｜ {c['timestamp']}")
                st.caption(f"記入者: {c['staff_name']}")
                st.write(c["comment"])
                if st.button("✅ 確認しました", key=f"confirm_mgr_notice_{mode_name}_{c['row_index']}"):
                    res = confirm_staff_comment(c["row_index"], c.get("timestamp", ""), c.get("cust_code", ""))
                    if res.get("status") == "success":
                        st.toast("確認しました！", icon="✅")
                        time.sleep(1)
                        st.rerun()
                    else:
                        st.error(f"確認処理に失敗しました: {res.get('message')}")


def render_tab1_notifications_section(mode_name):
    """TAB1（申請・差戻し修正）に、自分が申請した案件について管理職・業務担当・
    メンテナンスチェックから届いた差戻し・連絡の通知を一覧表示する。
    💡 以前は、申請者本人への差戻しが起きても、申請者自身はTAB1を開いて
    「差戻し・再修正が必要なデータ」一覧を自分で探さない限り気付けなかった。
    render_tab2_notifications_sectionと同じ仕組み（STAFF_COMMENT_SHEET）を
    使い、申請者本人にも気付けるようにする。"""
    user_name = str(st.session_state.get("user_name", "")).strip()
    if not user_name:
        return
    comments = [c for c in get_unconfirmed_staff_comments(user_name) if c["mode_name"] == mode_name]
    if not comments:
        return

    st.markdown(
        f"<div style='border:3px solid #e53935;border-radius:10px;padding:8px 14px;"
        f"background:#fff5f5;margin-bottom:12px;color:#b91c1c;font-weight:600;'>"
        f"🔔 あなたが申請した内容について、差戻し・連絡が{len(comments)}件あります</div>",
        unsafe_allow_html=True,
    )
    with st.expander(f"🔔 差戻し・連絡のお知らせ（{len(comments)}件）", expanded=True):
        for c in comments:
            with st.container(border=True):
                st.write(f"**{c['cust_name']}**（{c['cust_code']}） ｜ {c['timestamp']}")
                st.caption(f"記入者: {c['staff_name']}")
                st.write(c["comment"])
                if st.button("✅ 確認しました", key=f"confirm_applicant_notice_{mode_name}_{c['row_index']}"):
                    res = confirm_staff_comment(c["row_index"], c.get("timestamp", ""), c.get("cust_code", ""))
                    if res.get("status") == "success":
                        st.toast("確認しました！", icon="✅")
                        time.sleep(1)
                        st.rerun()
                    else:
                        st.error(f"確認処理に失敗しました: {res.get('message')}")


def render_tab3_own_transfers_section(
    mode_name, col, dest_sheet_csv, target_sheet_csv, target_sheet_url, dest_sheet_url,
    reopen_action, applicant_reject_action, update_check_action,
):
    """TAB3（業務担当メンテナンス処理）に、転記済みでまだチェックされていない
    申請の一覧を表示し、「転記を取り消す」ボタンでTAB3の転記待ちに戻せるようにする。
    内部的にはhandle_tab4_reject()の「業務担当への差戻し」と同じ処理を再利用する。
    💡 以前は「自分が転記したもの」だけに絞っていたが、他の業務担当が転記した
    ものでも、次のセクション（TAB4のチェック）がまだ終わっていなければ、ここから
    誰でも取り消せるように変更した（転記者名は一覧に表示して分かるようにする）。"""
    user_name = str(st.session_state.get("user_name", "")).strip()
    if not user_name:
        return
    try:
        df = read_csv_cached(dest_sheet_csv)
    except Exception:
        return
    if df.empty:
        return

    check_time_series = _safe_col_series(df, col["check_time"])
    process_time_series = _safe_col_series(df, col["process_time"])
    # 💡 取り消しは当日処理したものだけに限定する（日をまたいだ古い転記を
    # 誤って取り消してしまう事故を防ぐため）。
    pending_df = df[
        (check_time_series == "") &
        (process_time_series.str.startswith(_today_jst_str()))
    ]

    # 💡 以前は対象が0件のときセクションごと何も表示しなかったため、「そもそも機能が
    #    存在しない」ように見えてしまっていた。0件でも見出し自体は必ず表示する。
    with st.expander(f"📋 転記済みの申請（チェック待ち・{len(pending_df)}件）"):
        if pending_df.empty:
            st.caption("現在、チェック待ちの転記済み申請はありません。")
        # 💡 TAB4で次のセクションでのチェックが完了すると、この行はcheck_timeに
        #    日時が入ってpending_dfの対象から自動的に外れるため、検索範囲も自然に
        #    「まだチェックされていないもの」だけに限定される。
        search_kw = st.text_input(
            "🔍 顧客名・顧客コードで検索", key=f"tab3_search_{mode_name}",
            placeholder="検索したい顧客名または顧客コードを入力",
        ).strip()
        if search_kw:
            name_series = pending_df.iloc[:, col["cust_name"]].astype(str)
            code_series = pending_df.iloc[:, col["cust_code"]].astype(str)
            pending_df = pending_df[
                name_series.str.contains(search_kw, case=False, na=False) |
                code_series.str.contains(search_kw, case=False, na=False)
            ]
            if pending_df.empty:
                st.info("該当する申請が見つかりませんでした。")

        for idx, row in pending_df.iloc[::-1].iterrows():
            row_id = idx + 2

            def _v(col_key, r=row):
                i = col[col_key]
                return str(r.iloc[i]) if len(r) > i and pd.notna(r.iloc[i]) else ""

            c1, c2 = st.columns([4, 1])
            c1.write(f"**{_v('cust_name')}**（{_v('cust_code')}） ｜ 転記者: {_v('process_user')} ｜ 転記日時: {_v('process_time')}")
            if c2.button("🗑️ 転記を取り消す", key=f"cancel_transfer_{mode_name}_{row_id}"):
                ok, msg = handle_tab4_reject(
                    row, row_id, "業務担当", "業務担当による転記取り消し", user_name,
                    col, target_sheet_csv, target_sheet_url, dest_sheet_url,
                    reopen_action, applicant_reject_action, update_check_action,
                    mode_name,
                )
                if ok:
                    clear_sheet_cache(target_sheet_csv, dest_sheet_csv)
                    st.toast("転記を取り消し、転記待ちに戻しました。", icon="🗑️")
                    time.sleep(1)
                    st.rerun()
                else:
                    st.error(msg)


def handle_tab4_cancel_check(row, row_id, col, dest_sheet_url, update_check_action):
    """業務担当・管理者が、自分が完了させたメンテナンスチェックを取り消し、
    未チェックの状態に戻す（TAB4用）。"""
    base_row = ["" if pd.isna(row.iloc[i]) else str(row.iloc[i]) for i in range(len(row))]
    while len(base_row) < col["check_user"] + 1:
        base_row.append("")
    base_row[col["check_time"]] = ""
    base_row[col["check_user"]] = ""

    payload = {
        "action": update_check_action,
        "target_sheet_url": dest_sheet_url,
        "row_index": row_id,
        "updated_row": base_row,
    }
    return post_to_gas(payload)


def render_tab4_own_checks_section(mode_name, col, dest_sheet_csv, dest_sheet_url, update_check_action):
    """TAB4（メンテナンスチェック画面）に、チェック完了済み・まだ印刷されていない
    申請の一覧を表示し、「チェックを取り消す」ボタンで未チェックの状態に
    戻せるようにする（TAB2の承認取り消し・TAB3の転記取り消しと同じ考え方）。
    💡 以前は「自分がチェックしたもの」だけに絞っていたが、他の担当者がチェック
    したものでも、次のセクション（TAB5の印刷）がまだ終わっていなければ、ここから
    誰でも取り消せるように変更した（チェック者名は一覧に表示して分かるようにする）。"""
    user_name = str(st.session_state.get("user_name", "")).strip()
    if not user_name:
        return
    try:
        df = read_csv_cached(dest_sheet_csv)
    except Exception:
        return
    if df.empty:
        return

    check_time_series = _safe_col_series(df, col["check_time"])
    print_time_series = _safe_col_series(df, col["print_time"])
    # 💡 取り消しは当日処理したものだけに限定する（日をまたいだ古いチェックを
    # 誤って取り消してしまう事故を防ぐため）。
    pending_df = df[
        (check_time_series != "") & (print_time_series == "") &
        (check_time_series.str.startswith(_today_jst_str()))
    ]

    # 💡 TAB5で次のセクションでの印刷が完了すると、この行はprint_timeに日時が入って
    #    pending_dfの対象から自動的に外れるため、検索範囲も自然に「まだ印刷されて
    #    いないもの」だけに限定される。0件でも見出し自体は必ず表示する。
    with st.expander(f"📋 チェック完了済みの申請（印刷待ち・{len(pending_df)}件）"):
        if pending_df.empty:
            st.caption("現在、印刷待ちのチェック完了済み申請はありません。")
        search_kw = st.text_input(
            "🔍 顧客名・顧客コードで検索", key=f"tab4_search_{mode_name}",
            placeholder="検索したい顧客名または顧客コードを入力",
        ).strip()
        if search_kw:
            name_series = pending_df.iloc[:, col["cust_name"]].astype(str)
            code_series = pending_df.iloc[:, col["cust_code"]].astype(str)
            pending_df = pending_df[
                name_series.str.contains(search_kw, case=False, na=False) |
                code_series.str.contains(search_kw, case=False, na=False)
            ]
            if pending_df.empty:
                st.info("該当する申請が見つかりませんでした。")

        for idx, row in pending_df.iloc[::-1].iterrows():
            row_id = idx + 2

            def _v(col_key, r=row):
                i = col[col_key]
                return str(r.iloc[i]) if len(r) > i and pd.notna(r.iloc[i]) else ""

            c1, c2 = st.columns([4, 1])
            c1.write(f"**{_v('cust_name')}**（{_v('cust_code')}） ｜ チェック者: {_v('check_user')} ｜ チェック日時: {_v('check_time')}")
            if c2.button("🗑️ チェックを取り消す", key=f"cancel_check_{mode_name}_{row_id}"):
                res = handle_tab4_cancel_check(row, row_id, col, dest_sheet_url, update_check_action)
                if res.get("status") == "success":
                    clear_sheet_cache(dest_sheet_csv)
                    st.toast("チェックを取り消し、未チェックに戻しました。", icon="🗑️")
                    time.sleep(1)
                    st.rerun()
                else:
                    st.error(f"取り消しに失敗しました: {res.get('message')}")


def handle_tab5_cancel_print(row, row_id, col, dest_sheet_url, update_check_action):
    """業務担当が、印刷済みマークを解除し、もう一度TAB5の印刷対象（未印刷一覧）に
    戻す。
    💡 当初はMARK_PRINTEDアクション（印刷済みにする時に使うもの）をそのまま
    再利用し、print_timeだけ空文字で送って解除しようとしたが、GAS側の実装が
    `data.print_time || 現在時刻`という書き方になっており、空文字はJSで
    falsy（＝「指定なし」）と判定されてしまうため、空文字を送っても実際には
    現在時刻で上書きされてしまい、print_timeが一切クリアされず「解除しても
    印刷済みのまま」になってしまうバグがあった。
    そのため、TAB4のチェック取り消し（handle_tab4_cancel_check）と同じ、
    行全体を明示的にsetValuesで上書きするUPDATE_X_CHECK系アクションを
    再利用し、print_time列を確実に空文字へ書き戻す（他の列には触れない）。"""
    base_row = ["" if pd.isna(row.iloc[i]) else str(row.iloc[i]) for i in range(len(row))]
    while len(base_row) < col["print_time"] + 1:
        base_row.append("")
    base_row[col["print_time"]] = ""

    payload = {
        "action": update_check_action,
        "target_sheet_url": dest_sheet_url,
        "row_index": row_id,
        "updated_row": base_row,
    }
    return post_to_gas(payload)


def render_tab5_own_prints_section(mode_name, col, dest_sheet_csv, dest_sheet_url, update_check_action):
    """TAB5（加盟店別印刷画面）に、すでに印刷済みの申請一覧を表示し、
    「🔄 印刷済みを解除」ボタンでもう一度印刷対象に戻せるようにする
    （TAB2の承認取り消し・TAB3の転記取り消し・TAB4のチェック取り消しと同じ考え方）。
    💡 print_timeには「差戻し済みのため印刷対象外」という印刷しない目的の印も
    入ることがある（TAB4差戻し時の重複防止用・handle_tab4_reject参照）。これは
    実際に印刷したわけではないため、ここには出さない（出して解除できてしまうと、
    印刷重複防止の仕組みを無効化してしまうことになる）。"""
    user_name = str(st.session_state.get("user_name", "")).strip()
    if not user_name:
        return
    try:
        df = read_csv_cached(dest_sheet_csv)
    except Exception:
        return
    if df.empty:
        return

    print_time_series = _safe_col_series(df, col["print_time"])
    # 💡 解除は当日処理したものだけに限定する（日をまたいだ古い印刷済みデータを
    # 誤って解除してしまう事故を防ぐため）。
    printed_df = df[
        (print_time_series != "") &
        (~print_time_series.str.contains("差戻し済みのため印刷対象外", na=False)) &
        (print_time_series.str.startswith(_today_jst_str()))
    ]

    with st.expander(f"📋 印刷済みの申請（{len(printed_df)}件・もう一度印刷したい場合はここから解除できます）"):
        if printed_df.empty:
            st.caption("現在、印刷済みの申請はありません。")
        search_kw = st.text_input(
            "🔍 顧客名・顧客コードで検索", key=f"tab5_search_{mode_name}",
            placeholder="検索したい顧客名または顧客コードを入力",
        ).strip()
        if search_kw:
            name_series = printed_df.iloc[:, col["cust_name"]].astype(str)
            code_series = printed_df.iloc[:, col["cust_code"]].astype(str)
            printed_df = printed_df[
                name_series.str.contains(search_kw, case=False, na=False) |
                code_series.str.contains(search_kw, case=False, na=False)
            ]
            if printed_df.empty:
                st.info("該当する申請が見つかりませんでした。")

        for idx, row in printed_df.iloc[::-1].iterrows():
            row_id = idx + 2

            def _v(col_key, r=row):
                i = col[col_key]
                return str(r.iloc[i]) if len(r) > i and pd.notna(r.iloc[i]) else ""

            c1, c2 = st.columns([4, 1])
            c1.write(f"**{_v('cust_name')}**（{_v('cust_code')}） ｜ 印刷日時: {_v('print_time')}")
            if c2.button("🔄 印刷済みを解除", key=f"cancel_print_{mode_name}_{row_id}"):
                res = handle_tab5_cancel_print(row, row_id, col, dest_sheet_url, update_check_action)
                if res.get("status") == "success":
                    clear_sheet_cache(dest_sheet_csv)
                    st.toast("印刷済みを解除しました。もう一度印刷対象に表示されます。", icon="🔄")
                    time.sleep(1)
                    st.rerun()
                else:
                    st.error(f"解除に失敗しました: {res.get('message')}")


def render_tab_header_pending_css(target_csv, dest_csv, status_col, check_col, print_col, tab_visible_nums, applicant_col=1):
    """TAB1（メンテナンス/差戻し修正・差戻し）=赤、TAB2（管理職チェック/承認待ち）=黄、
    TAB3（業務担当メンテナンス処理/転記待ち）=緑、TAB4（メンテナンスチェック/未チェック）=赤、
    TAB5（加盟店別印刷/未印刷）=ピンクで、それぞれ未処理がある場合だけ、そのタブの見出し
    （st.tabsのタブボタン自体）に色付きの枠をつける。render_section_pending_bannerはタブの
    中身に出す文言、こちらはタブを開く前から見出し自体の色でひと目でわかるようにするためのもの。
    💡 TAB1の差戻しは、ログイン中のユーザー（st.session_state の user_role / user_name）が
    本人の申請分を持っている場合だけ対象にする（_pending_reasons_from_dfsと同じ絞り込み。
    差戻し修正タブ自体が常に申請者本人のみに絞り込んで表示するため、権限0でも例外にせず
    本人の申請分だけで判定する）。
    💡 st.tabsの各タブは個別のkeyを持てずCSSで直接狙えないため、実際に表示されている
    タブ番号の並び順（tab_visible_nums＝tab_visible()でフィルタ済みのもの）から、
    何番目のタブボタンか（nth-child）を逆算して当てる。権限によって表示されるタブの
    数・順番が変わるため、呼び出し側は必ずそのモードで実際に使っているtab_visible_nums
    をそのまま渡すこと。st.tabs()を呼ぶ「前」に呼び出す必要がある
    （タブの見出しが描画される前にスタイルを注入しておくため）。"""
    df_t = _fetch_csv_or_none(target_csv)
    df_d = _fetch_csv_or_none(dest_csv)

    my_name = str(st.session_state.get("user_name", "")).strip()

    pending = {1: False, 2: False, 3: False, 4: False, 5: False}
    try:
        if df_t is not None and not df_t.empty and len(df_t.columns) > status_col:
            status_series = df_t.iloc[:, status_col].astype(str).str.strip()

            if my_name and len(df_t.columns) > applicant_col:
                applicant_series = df_t.iloc[:, applicant_col].astype(str).str.strip()
                pending[1] = bool(((status_series == "差戻し") & (applicant_series == my_name)).any())

            pending[2] = bool((status_series == "申請中").any())
            pending_transfer = (
                (~df_t.iloc[:, status_col].isna()) &
                (~status_series.isin(["", "申請中", "差戻し", "削除", "業務転記済", "nan"]))
                & (~self_approval_hidden_mask(df_t, status_col))
            )
            pending[3] = bool(pending_transfer.any())
    except Exception:
        pass

    try:
        if df_d is not None and not df_d.empty:
            if len(df_d.columns) > check_col:
                pending[4] = bool((df_d.iloc[:, check_col].fillna("").astype(str).str.strip() == "").any())
            if len(df_d.columns) > print_col and len(df_d.columns) > check_col:
                checked = df_d.iloc[:, check_col].fillna("").astype(str).str.strip() != ""
                not_printed = df_d.iloc[:, print_col].fillna("").astype(str).str.strip() == ""
                pending[5] = bool((checked & not_printed).any())
    except Exception:
        pass

    colors = {1: "#e53935", 2: "#f1c40f", 3: "#22c55e", 4: "#e53935", 5: "#ec4899"}
    css_parts = []
    for tab_no, color in colors.items():
        if not pending[tab_no] or tab_no not in tab_visible_nums:
            continue
        position = tab_visible_nums.index(tab_no) + 1
        # 💡 :nth-child ではなく :nth-of-type を使う。st.tabsのタブ一覧には、選択中タブの
        # 下線などを描画する別要素が混ざることがあり、:nth-childだと数がずれて別のタブに
        # 色が付いてしまう不具合があった。:nth-of-typeならタブ本体の要素だけを数えるため、
        # このズレが起きない。
        # 💡 StreamlitのバージョンによってタブのDOM構造が異なる（古いバージョンは
        # button[data-baseweb="tab"]、新しいバージョン（react-aria化後）はdiv[role="tab"]
        # [data-testid="stTab"]）ため、両方のセレクタを併記しておく。一致しない方は単に
        # 何にもマッチしないだけなので無害（実際にこの不一致が原因で、Streamlitのバージョンが
        # 上がった際にタブ見出しの色付けが丸ごと効かなくなる不具合が起きていたため、
        # 両対応にして片方のStreamlitバージョンが変わっても追従できるようにしている）。
        css_parts.append(
            f'div[data-baseweb="tab-list"] button[data-baseweb="tab"]:nth-of-type({position}),'
            f' div[role="tablist"] div[data-testid="stTab"]:nth-of-type({position}) {{'
            f' border: 3px solid {color} !important;'
            f' border-radius: 6px !important;'
            f' box-shadow: 0 0 0 1px {color} !important; }}'
        )
    if css_parts:
        st.markdown(f"<style>{''.join(css_parts)}</style>", unsafe_allow_html=True)


def get_pending_modes(mode_defs):
    """メンテナンス業務トップの全モード分の「対応待ちデータあり」判定をまとめて行う。
    mode_defs: [(mode_key, label, target_csv, dest_csv, status_col, check_col, print_col), ...]
    （申請者/担当者の列は全モード共通でB列＝index1のため、mode_defsには含めていない）
    9モード分（最大18件）のシート読み込みを1件ずつ順番に行うと、キャッシュが切れた
    タイミング（60秒ごと）でボタン行の表示が毎回数秒〜十数秒待たされてしまうため、
    ThreadPoolExecutorで並列に読み込むことで待ち時間を大きく縮める
    （各読み込み自体はキャッシュ付きの_fetch_csv_or_noneなので、2回目以降はほぼ一瞬で返る）。
    ログイン中のユーザー（st.session_state の user_role / user_name）を基準に絞り込む
    （差戻しは申請者本人、承認待ちは管理職、転記・チェック・印刷待ちは業務担当のみに見える）。
    戻り値: {mode_key: ["差戻し1件", "未チェック2件", ...]} の辞書（対応待ちがあるモードのみ）。
    setとして使っていた既存の呼び出し元（`if pending_modes:` や `for m in pending_modes`）は
    辞書でもそのまま動く（キーがmode_keyのため）。理由の内訳はボタンが赤い根拠を画面上で
    確認できるようにするためのもの。"""
    urls = []
    for _mode_key, _label, target_csv, dest_csv, *_rest in mode_defs:
        urls.append(target_csv)
        urls.append(dest_csv)
    unique_urls = list(dict.fromkeys(urls))

    fetched = {}
    if unique_urls:
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(16, len(unique_urls))) as executor:
            future_to_url = {executor.submit(_fetch_csv_or_none, u): u for u in unique_urls}
            for future in concurrent.futures.as_completed(future_to_url):
                url = future_to_url[future]
                try:
                    fetched[url] = future.result()
                except Exception:
                    fetched[url] = None

    user_role = st.session_state.get("user_role", "")
    user_name = st.session_state.get("user_name", "")

    pending_modes = {}
    for mode_key, _label, target_csv, dest_csv, status_col, check_col, print_col in mode_defs:
        try:
            reasons = _pending_reasons_from_dfs(
                fetched.get(target_csv), fetched.get(dest_csv), status_col, check_col, print_col,
                user_role=user_role, user_name=user_name,
            )
            if reasons:
                pending_modes[mode_key] = reasons
        except Exception:
            pass
    return pending_modes



# --- 権限ごとのタブ表示制御 ---
# 権限0＝全タブ表示、権限1＝TAB1・TAB2のみ、権限2＝TAB1のみ、権限3＝TAB3・4・5のみ
# TAB6（🔍 過去の申請検索）は、承認・処理が完了した過去データを検索するだけの
# 読み取り専用機能のため、権限に関わらず全ユーザーに表示する。
# 権限の値は、ログイン時（app.py）にユーザーマスターシート（F列）から取得され
# st.session_state["user_role"] にセットされているものをそのまま使う。
ROLE_TAB_ACCESS = {
    "0": {1, 2, 3, 4, 5, 6},
    "1": {1, 2, 6},
    "2": {1, 6},
    "3": {3, 4, 5, 6},
}

RESTRICTED_TAB_MSG = "🔒 この機能は現在の権限では表示できません。"


def get_current_role():
    """ログイン中のユーザーの権限（app.pyのログイン処理でユーザーマスターF列から
    取得され st.session_state["user_role"] にセットされたもの）を返す。
    未ログイン等で値が無い場合は安全側として"0"（全権限）扱いにする。
    シート側の読み込み方によっては数値列が"2.0"のような文字列になってしまう
    ことがあるため、念のため前後の空白除去と末尾".0"の除去で正規化する。"""
    role = st.session_state.get("user_role", "0")
    role = str(role).strip()
    if role.endswith(".0"):
        role = role[:-2]
    return role


def is_self_approving_applicant():
    """申請者自身が権限0（全権限）・1（管理職）の場合、その人が自分で申請した
    内容は管理職チェック（TAB2）を経由せず、申請した時点で即「承認済み・業務転記
    待ち」の状態にしてよいかどうかを返す。この場合、サイン（status_sign）には
    承認した管理職の名前の代わりに申請者自身の名前を入れる。"""
    return get_current_role() in ("0", "1")


def tab_visible(tab_no):
    """指定タブ番号（1〜6）が現在の権限で表示可能かどうかを返す。
    未知の権限値の場合は安全側（全タブ表示）にフォールバックする。"""
    role = str(get_current_role())
    return tab_no in ROLE_TAB_ACCESS.get(role, {1, 2, 3, 4, 5, 6})


def _load_contract_df():
    """ご契約データシートを読み込む（read_csv_cachedにより短時間キャッシュされる）"""
    try:
        df_contract = read_csv_cached(CONTRACT_DATA_CSV, storage_options={"User-Agent": "Mozilla/5.0"})
    except Exception:
        return None
    if df_contract.empty:
        return None
    return df_contract
