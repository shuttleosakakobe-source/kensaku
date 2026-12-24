"""「解約のメンテナンス」モード（申請・承認・業務転記・チェック・印刷の5タブ）。
顧客検索は他モードと同じ。検索した顧客のご契約データ（契約内容変更で使っているものと同じ
参照シート）から、契約中の全商品について契約内容変更と同じ計算式（契約数×(4÷交換周期)×商品単価）
で月額換算金額を合計し、それにご契約データのO列（C週納品数）の数字も合計して加えたものを
「基礎売上」として自動計算する。その後に解約理由・連絡担当者様・回収日・回収ルート・特記事項を
まとめて1件分入力する、期間ストップ／その他のメンテナンスに近いシンプルな構成。"""
import streamlit as st
import pandas as pd
import requests
import hashlib
from datetime import datetime
import time

from views.maint_common import (
    clear_sheet_cache, render_tab_body, rerun_tab,
    self_approval_hidden_mask,
    JST, CUSTOMER_MASTER_CSV, PRINT_SHEET_ID,
    post_to_gas, build_print_pdf_url, read_csv_cached,
    tab_visible, RESTRICTED_TAB_MSG, send_staff_comment, render_section_pending_banner,
    render_tab_header_pending_css, handle_tab4_reject,
    render_tab2_own_approvals_section, render_tab2_notifications_section, render_tab3_own_transfers_section,
    render_internal_note, render_tab4_own_checks_section, is_already_transferred,
    find_already_transferred_row_id,
    render_duplicate_transfer_guard, render_tab5_own_prints_section,
    render_tab1_notifications_section,
    BUSINESS_TAB_KEY, is_self_approving_applicant,
)
from views.contract_view import (
    get_contract_products, calc_cc_amount, _cc_to_float, _cc_format_yen,
)

CX_MODE_NAME = "解約"


# ==========================================
# 「解約のメンテナンス」モード用シート
# ==========================================
# TAB1・TAB2用（申請〜承認）
CX_TARGET_SHEET_URL = "https://docs.google.com/spreadsheets/d/1Fwdtp6ZLvbg3_ksslQgHPcL0CENZ4JXjZ2cInvWlhXo/edit?gid=1701467342#gid=1701467342"
CX_TARGET_SHEET_CSV = "https://docs.google.com/spreadsheets/d/1Fwdtp6ZLvbg3_ksslQgHPcL0CENZ4JXjZ2cInvWlhXo/gviz/tq?tqx=out:csv&gid=1701467342"
# TAB3・TAB4用（転記〜チェック）
CX_DEST_SHEET_URL = "https://docs.google.com/spreadsheets/d/1iiiCnlP0_wLgIJ092qiorb-Dj4O1GwNt_J9z92VXQNI/edit?gid=2129132264#gid=2129132264"
CX_DEST_SHEET_CSV = "https://docs.google.com/spreadsheets/d/1iiiCnlP0_wLgIJ092qiorb-Dj4O1GwNt_J9z92VXQNI/gviz/tq?tqx=out:csv&gid=2129132264"

# 解約のメンテナンス：列インデックス（0始まり）
# A タイムスタンプ, B 担当者(申請者), C 顧客コード, D 顧客名, E 加盟店, F 加盟店コード,
# G 基礎売上, H 解約理由, I 連絡担当者様, J 回収日, K 回収ルート, L 特記事項,
# M サイン(ステータス/承認者名), N 日時(承認日時), O コメント(承認コメント/差戻し理由),
# P 処理日, Q 処理者, R チェック日, S チェック者, T 印刷済
CX_COL = {
    "timestamp": 0, "applicant": 1, "cust_code": 2, "cust_name": 3,
    "store_name": 4, "store_code": 5,
    "base_sales": 6, "reason": 7, "contact_person": 8,
    "collection_date": 9, "collection_route": 10, "comment": 11,
    "status_sign": 12, "approval_time": 13, "approval_comment": 14,
    "process_time": 15, "process_user": 16,
    "check_time": 17, "check_user": 18,
    "print_time": 19,
    # 💡 rejector_name・reject_dateは「差戻し一覧」用に、差戻し修正(TAB1)・管理職チェック(TAB2)
    # だけがTARGET_SHEET側で使う列（process_time・process_userと同じ列番号だが、あちらは
    # 転記後のDEST_SHEET側の列として使われるため実際には衝突しない）。
    "rejector_name": 15, "reject_date": 16,
}

# 「解約のメンテナンス」モードTAB5用：加盟店別 印刷フォーマットのスプレッドシート（同じブック内・別タブ）
CX_PRINT_SHEET_GID = "2137607944"
CX_PRINT_SHEET_URL = f"https://docs.google.com/spreadsheets/d/{PRINT_SHEET_ID}/edit?gid={CX_PRINT_SHEET_GID}#gid={CX_PRINT_SHEET_GID}"
# 1ページに5件まで配置。各件の起点行（A列、店名/顧客名/責任者/処理者の行）：
# 1件目=4, 2件目=13, 3件目=22, 4件目=31, 5件目=40（実テンプレートをクリックして確認：ブロックの高さは9行で均一）
CX_PRINT_BASE_ROWS = [4, 13, 22, 31, 40]


def calc_kaiyaku_base_sales(cust_code):
    """指定した顧客コードの契約商品すべてについて、契約内容変更（calc_cc_amount：
    契約数×(4÷交換周期)×商品単価）と同じ計算式で月額換算金額を合計し、それに加えて
    ご契約データのO列（C週納品数）の数字もそのまま合計して足し合わせる。"""
    products = get_contract_products(cust_code)
    if not products:
        return 0.0
    total = 0.0
    for p in products:
        total += calc_cc_amount(p["price"], p["cycle"], p["week_a"], p["week_b"], p["week_c"], p["week_d"])
        total += _cc_to_float(p["week_c"])  # O列（C週納品数）の数字をそのまま加算
    return total


def render_cancel_tabs():
    # 💡 【CSS調整】disabled入力の文字が薄くて読みにくいのを解消
    st.markdown("""
        <style>
        div[data-testid="stTextInput"] input,
        div[data-testid="stTextArea"] textarea,
        div[data-testid="stNumberInput"] input {
            -webkit-text-fill-color: #31333F !important;
            color: #31333F !important;
            opacity: 1 !important;
        }
        input:disabled, input:read-only, input[aria-disabled="true"],
        textarea:disabled, textarea:read-only, textarea[aria-disabled="true"] {
            -webkit-text-fill-color: #31333F !important;
            color: #31333F !important;
            opacity: 1 !important;
        }
        div[data-testid="stTextInput"], div[data-testid="stTextArea"], div[data-testid="stSelectbox"],
        div[data-testid="stTextInput"] label, div[data-testid="stTextArea"] label, div[data-testid="stSelectbox"] label,
        div[data-testid="stWidgetLabel"], div[data-testid="stWidgetLabel"] p, div[data-testid="stWidgetLabel"] label {
            opacity: 1 !important;
            color: #31333F !important;
            -webkit-text-fill-color: #31333F !important;
        }
        div[data-testid="stSelectbox"] div[aria-disabled="true"],
        div[data-testid="stSelectbox"] div[aria-disabled="true"] * {
            opacity: 1 !important;
            color: #31333F !important;
        }
        div[data-testid="stForm"] button[disabled] {
            display: none !important;
        }
        </style>
    """, unsafe_allow_html=True)

    st.header("🚫 解約メンテナンス申請・承認・業務処理システム")

    if "user_name" not in st.session_state:
        st.session_state["user_name"] = "眞田 隆司"

    if "cx_form_clear_key" not in st.session_state:
        st.session_state["cx_form_clear_key"] = 0

    rclear = f"_{st.session_state['cx_form_clear_key']}"

    for _key, _default in [
        (f"cx_ccode{rclear}", ""), (f"cx_cname{rclear}", ""),
        (f"cx_scode{rclear}", ""), (f"cx_sname{rclear}", ""),
        (f"cx_base_sales{rclear}", ""),
    ]:
        if _key not in st.session_state:
            st.session_state[_key] = _default

    if "cx_searched_ccode" not in st.session_state:
        st.session_state["cx_searched_ccode"] = ""

    def _tab6_body():
        st.subheader("🔍 過去の申請検索")
        st.caption("承認・処理が完了した過去の申請データを検索できます。")

        _col6 = CX_COL

        col_f1, col_f2, col_f3 = st.columns(3)
        f_cust_code = col_f1.text_input("顧客コード", key="x_tab_search_cust_code")
        f_applicant = col_f2.text_input("担当者名", key="x_tab_search_applicant")
        f_date_type = col_f3.selectbox("期間の基準日", ["申請日", "処理日"], key="x_tab_search_date_type")

        col_d1, col_d2 = st.columns(2)
        f_date_from = col_d1.date_input("開始日", value=None, key="x_tab_search_date_from")
        f_date_to = col_d2.date_input("終了日", value=None, key="x_tab_search_date_to")

        if st.button("🔍 検索する", key="x_tab_search_btn"):
            try:
                clear_sheet_cache(CX_TARGET_SHEET_CSV, CX_DEST_SHEET_CSV)
                df_search = read_csv_cached(CX_DEST_SHEET_CSV)
            except Exception as e:
                st.error(f"データ取得エラー: {e}")
                df_search = pd.DataFrame()

            if df_search.empty:
                st.info("対象データがありません。")
            else:
                mask = pd.Series(True, index=df_search.index)
                idx_cust_code = _col6.get("cust_code")
                idx_applicant = _col6.get("applicant")
                idx_timestamp = _col6.get("timestamp")
                idx_process_time = _col6.get("process_time")
                idx_cust_name = _col6.get("cust_name")
                idx_store_name = _col6.get("store_name")

                if f_cust_code and idx_cust_code is not None and len(df_search.columns) > idx_cust_code:
                    mask &= df_search.iloc[:, idx_cust_code].fillna("").astype(str).str.strip() == str(f_cust_code).strip()

                if f_applicant and idx_applicant is not None and len(df_search.columns) > idx_applicant:
                    mask &= df_search.iloc[:, idx_applicant].fillna("").astype(str).str.contains(str(f_applicant).strip(), na=False)

                date_col_idx = idx_timestamp if f_date_type == "申請日" else idx_process_time
                if (f_date_from or f_date_to) and date_col_idx is not None and len(df_search.columns) > date_col_idx:
                    parsed_dates = pd.to_datetime(df_search.iloc[:, date_col_idx], errors="coerce")
                    if f_date_from:
                        mask &= parsed_dates >= pd.Timestamp(f_date_from)
                    if f_date_to:
                        mask &= parsed_dates <= (pd.Timestamp(f_date_to) + pd.Timedelta(days=1) - pd.Timedelta(seconds=1))

                result_df = df_search[mask]

                if result_df.empty:
                    st.info("条件に一致するデータは見つかりませんでした。")
                else:
                    st.success(f"📋 検索結果: **{len(result_df)} 件**")
                    for idx, row in result_df.iterrows():
                        def _val(col_idx):
                            if col_idx is None or len(row) <= col_idx or pd.isna(row.iloc[col_idx]):
                                return ""
                            return str(row.iloc[col_idx])

                        cust_code_v = _val(idx_cust_code)
                        cust_name_v = _val(idx_cust_name)
                        store_name_v = _val(idx_store_name)
                        applicant_v = _val(idx_applicant)
                        timestamp_v = _val(idx_timestamp)
                        process_time_v = _val(idx_process_time)

                        expander_label = f"📌 【{store_name_v or '未設定'}】 {cust_name_v}（{cust_code_v}） | 申請日: {timestamp_v}"
                        with st.expander(expander_label):
                            st.write("**📋 申請内容**")

                            s6_c1, s6_c2, s6_c3 = st.columns(3)
                            s6_c1.text_input("顧客コード", value=cust_code_v, disabled=True, key=f"s6_ccode_{idx}")
                            s6_c2.text_input("顧客名", value=cust_name_v, disabled=True, key=f"s6_cname_{idx}")
                            s6_c3.text_input("加盟店コード", value=_val(_col6.get("store_code")), disabled=True, key=f"s6_scode_{idx}")

                            s6_d1, s6_d2, s6_d3 = st.columns(3)
                            s6_d1.text_input("加盟店名", value=store_name_v, disabled=True, key=f"s6_sname_{idx}")
                            s6_d2.text_input("申請者名", value=applicant_v, disabled=True, key=f"s6_app_{idx}")
                            s6_d3.text_input("承認者", value=_val(_col6.get("status_sign")), disabled=True, key=f"s6_mgr_{idx}")

                            s6_e1, s6_e2, s6_e3 = st.columns(3)
                            s6_e1.text_input("基礎売上", value=_val(_col6.get("base_sales")), disabled=True, key=f"s6_sales_{idx}")
                            s6_e2.text_input("回収日", value=_val(_col6.get("collection_date")), disabled=True, key=f"s6_cdate_{idx}")
                            s6_e3.text_input("回収ルート", value=_val(_col6.get("collection_route")), disabled=True, key=f"s6_croute_{idx}")

                            st.text_input("解約理由", value=_val(_col6.get("reason")), disabled=True, key=f"s6_reason_{idx}")
                            st.text_input("連絡担当者様", value=_val(_col6.get("contact_person")), disabled=True, key=f"s6_contact_{idx}")
                            s6_com = _val(_col6.get("comment"))
                            if s6_com.strip():
                                st.text_area("特記事項", value=s6_com, disabled=True, key=f"s6_com_{idx}")

                            st.write("---")
                            st.write(f"**処理日時：** {process_time_v}　**処理者：** {_val(_col6.get('process_user'))}")

    _x_tab_all_labels = [
        "📝 メンテナンス / 差戻し修正",
        "🔍 管理職チェック",
        "🚚 業務担当メンテナンス処理",
        "✅ メンテナンスチェック画面",
        "🖨️ 加盟店別 印刷",
        "🔍 過去の申請検索",
    ]
    _x_tab_visible_nums = [_n for _n in range(1, 7) if tab_visible(_n)]
    if not _x_tab_visible_nums:
        st.info(RESTRICTED_TAB_MSG)
        _tab_map = {}
    else:
        render_tab_header_pending_css(
            CX_TARGET_SHEET_CSV, CX_DEST_SHEET_CSV,
            CX_COL["status_sign"], CX_COL["check_time"], CX_COL["print_time"],
            _x_tab_visible_nums,
        )
        _x_tab_objs = st.tabs([_x_tab_all_labels[_n - 1] for _n in _x_tab_visible_nums], key=BUSINESS_TAB_KEY, on_change="rerun")
        _tab_map = dict(zip(_x_tab_visible_nums, _x_tab_objs))

    # ==========================================
    # TAB 1: 申請・差戻し対応
    # ==========================================
    def _tab1_body():
        st.subheader("📝 メンテナンス / 差戻し修正")
        render_tab1_notifications_section(CX_MODE_NAME)
        with st.expander("➕ 新規申請フォームを開く", expanded=True):

            col_search_input, col_search_btn, col_search_clear = st.columns([4, 1, 1])
            cust_code_input = col_search_input.text_input(
                "🔍 顧客コード入力",
                value=st.session_state["cx_searched_ccode"],
                key=f"cx_cust_code_search{rclear}"
            )
            btn_search = col_search_btn.button("🔍 検索", use_container_width=True, type="secondary", key=f"cx_search_btn{rclear}")
            btn_search_clear = col_search_clear.button("✖️ クリア", use_container_width=True, key=f"cx_cust_code_clear{rclear}")

            if btn_search_clear:
                st.session_state["cx_searched_ccode"] = ""
                st.session_state.pop(f"cx_cust_code_search{rclear}", None)
                st.session_state.pop(f"cx_ccode{rclear}", None)
                st.session_state.pop(f"cx_sname{rclear}", None)
                st.session_state.pop(f"cx_cname{rclear}", None)
                st.session_state.pop(f"cx_scode{rclear}", None)
                st.rerun()

            if btn_search:
                if cust_code_input:
                    try:
                        df_master = read_csv_cached(
                            CUSTOMER_MASTER_CSV,
                            storage_options={"User-Agent": "Mozilla/5.0"}
                        )
                        matched = df_master[df_master.iloc[:, 1].astype(str).str.strip() == str(cust_code_input).strip()]

                        if not matched.empty:
                            last_row = matched.iloc[-1]
                            st.session_state["cx_searched_ccode"] = str(cust_code_input)
                            st.session_state[f"cx_ccode{rclear}"] = str(cust_code_input)
                            st.session_state[f"cx_sname{rclear}"] = str(last_row.iloc[0]) if pd.notna(last_row.iloc[0]) else ""
                            st.session_state[f"cx_cname{rclear}"] = str(last_row.iloc[2]) if pd.notna(last_row.iloc[2]) else ""
                            st.session_state[f"cx_scode{rclear}"] = str(last_row.iloc[4]) if pd.notna(last_row.iloc[4]) else ""

                            # 💡 検索した顧客の契約中の全商品から「基礎売上」を自動計算する
                            #    （契約内容変更のcalc_cc_amount＝契約数×(4÷交換周期)×商品単価 の合計
                            #    ＋ ご契約データのO列＝C週納品数 の数字の合計）
                            base_sales = calc_kaiyaku_base_sales(cust_code_input)
                            st.session_state[f"cx_base_sales{rclear}"] = f"{base_sales:.0f}"

                            st.toast("顧客情報を取得し、基礎売上を計算しました！", icon="✅")
                            rerun_tab()
                        else:
                            st.warning("該当する顧客データが見つかりませんでした。")
                    except Exception as e:
                        st.error(f"マスタ参照エラー: {e}")
                else:
                    st.warning("顧客コードを入力してください。")

            st.write("---")
            st.write("**📋 入力情報**")

            row1_col1, row1_col2, row1_col3 = st.columns(3)
            customer_code = row1_col1.text_input("顧客コード", key=f"cx_ccode{rclear}")
            customer_name = row1_col2.text_input("顧客名", key=f"cx_cname{rclear}")
            store_name = row1_col3.text_input("加盟店名", key=f"cx_sname{rclear}")

            row1b_col1, row1b_col2 = st.columns(2)
            store_code = row1b_col1.text_input("加盟店コード", key=f"cx_scode{rclear}")
            applicant = row1b_col2.text_input("担当者", value=st.session_state["user_name"], key=f"cx_app{rclear}")

            cx_base_sales = st.text_input(
                "基礎売上（顧客コードで検索すると自動計算されます。必要に応じて修正できます）",
                key=f"cx_base_sales{rclear}"
            )
            st.caption(f"表示: {_cc_format_yen(cx_base_sales) if cx_base_sales else '未計算'}")

            st.write("---")

            if "cx_submitting" not in st.session_state:
                st.session_state["cx_submitting"] = False

            with st.form("cx_submit_form"):
                st.form_submit_button("（Enterキー無効化用）", disabled=True, use_container_width=True)

                cx_reason = st.text_area("解約理由", key=f"cx_reason{rclear}")
                cx_contact = st.text_input("連絡担当者様", key=f"cx_contact{rclear}")
                cx_collection_date_val = st.date_input("回収日", value=None, key=f"cx_collection_date{rclear}")
                cx_collection_date = cx_collection_date_val.strftime("%Y/%m/%d") if cx_collection_date_val else ""
                cx_collection_route = st.text_input("回収ルート", key=f"cx_collection_route{rclear}")
                cx_comment = st.text_area("特記事項", key=f"cx_comment{rclear}")

                btn_submit = st.form_submit_button(
                    "新規申請を送信", type="primary",
                    disabled=st.session_state["cx_submitting"],
                )

                if btn_submit:
                    if not customer_code.strip() or not cx_reason.strip() or not cx_contact.strip():
                        st.error("⚠️ 「顧客コード」「解約理由」「連絡担当者様」は必須項目です。入力してください。")
                    else:
                        st.session_state["cx_submitting"] = True
                        try:
                            now_str = datetime.now(JST).strftime("%Y/%m/%d %H:%M:%S")

                            if is_self_approving_applicant():
                                status_sign, approval_time, approval_comment = (
                                    applicant, now_str, "権限者本人の申請のため管理職チェック不要"
                                )
                            else:
                                status_sign, approval_time, approval_comment = "申請中", "", ""

                            full_row = [
                                now_str, applicant, customer_code, customer_name, store_name, store_code,
                                cx_base_sales, cx_reason, cx_contact, cx_collection_date, cx_collection_route, cx_comment,
                                status_sign, approval_time, approval_comment
                            ]

                            payload = {
                                "action": "SUBMIT_CANCEL_CHANGE",
                                "target_sheet_url": CX_TARGET_SHEET_URL,
                                "full_row": full_row
                            }
                            with st.spinner("送信しています..."):
                                res = post_to_gas(payload)
                        finally:
                            st.session_state["cx_submitting"] = False

                        if res.get("status") == "success":
                            st.toast("新規申請を送信しました！", icon="🎉")
                            st.session_state["cx_searched_ccode"] = ""
                            st.session_state["cx_form_clear_key"] += 1
                            time.sleep(1)
                            st.rerun()
                        else:
                            st.error(f"送信失敗: {res.get('message')}")

        st.write("---")
        st.subheader("⚠️ 差戻し・再修正が必要なデータ")
        try:
            df = read_csv_cached(CX_TARGET_SHEET_CSV)
            if not df.empty and len(df.columns) > CX_COL["status_sign"]:
                # 💡 差戻し一覧は「自分が申請したもの」だけに絞る。以前は絞り込みが無く、
                # 他のスタッフが申請して差し戻された案件まで全員の画面に出てしまい、
                # 本人以外が気づいて触ってしまう不具合があった。
                _current_user = str(st.session_state.get("user_name", "")).strip()
                rejected_df = df[
                    (df.iloc[:, CX_COL["status_sign"]].astype(str).str.strip() == "差戻し") &
                    (df.iloc[:, CX_COL["applicant"]].astype(str).str.strip() == _current_user)
                ]
                render_section_pending_banner("差戻し", len(rejected_df))
                if rejected_df.empty:
                    st.info("現在、差戻しデータはありません。")
                else:
                    for idx, row in rejected_df.iloc[::-1].iterrows():
                        row_id = idx + 2
                        # 💡 row_sigはこの行の内容のハッシュ。差戻し→再申請→（再び差戻し）を
                        #    繰り返すとrow_idは使い回されるため、ウィジェットのkeyがrow_idだけ
                        #    だとStreamlitが前回編集時の値をsession_stateに持ったままにしてしまい、
                        #    2回目以降の差戻しで最新の差戻し理由・内容ではなく前回入力した古い値が
                        #    フォームに残り続ける不具合があった（route_viewで先に対応済みの手法）。
                        #    内容が変わるたびにrow_sigも変わるので、keyに含めることで確実に
                        #    最新の内容でフォームが初期化される。
                        row_sig = hashlib.md5(
                            "|".join(
                                "" if pd.isna(row.iloc[i]) else str(row.iloc[i])
                                for i in range(len(row))
                            ).encode("utf-8")
                        ).hexdigest()[:8]

                        def _v(col_key, r=row):
                            i = CX_COL[col_key]
                            return str(r.iloc[i]) if len(r) > i and pd.notna(r.iloc[i]) else ""

                        rej_comment = _v("approval_comment")
                        rejector_name = _v("rejector_name")
                        reject_date = _v("reject_date") or _v("approval_time")

                        with st.expander(f"🔴 【差戻し】{_v('cust_name')} (行: {row_id}) | 理由: {rej_comment}"):
                            cx_re_submitting_key = f"cx_re_submitting_{row_id}_{row_sig}"
                            if cx_re_submitting_key not in st.session_state:
                                st.session_state[cx_re_submitting_key] = False

                            with st.form(key=f"cx_resubmit_form_{row_id}_{row_sig}"):
                                st.form_submit_button("（Enterキー無効化用）", disabled=True, use_container_width=True)

                                st.write("**📋 入力情報修正**")

                                r1_1, r1_2, r1_3 = st.columns(3)
                                edit_cust_code = r1_1.text_input("顧客コード", value=_v("cust_code"), key=f"cx_re_ccode_{row_id}_{row_sig}")
                                edit_cust_name = r1_2.text_input("顧客名", value=_v("cust_name"), key=f"cx_re_cname_{row_id}_{row_sig}")
                                edit_store_code = r1_3.text_input("加盟店コード", value=_v("store_code"), key=f"cx_re_scode_{row_id}_{row_sig}")

                                r2_1, r2_2 = st.columns(2)
                                edit_store_name = r2_1.text_input("加盟店", value=_v("store_name"), key=f"cx_re_sname_{row_id}_{row_sig}")
                                edit_applicant = r2_2.text_input("担当者", value=_v("applicant"), key=f"cx_re_app_{row_id}_{row_sig}")

                                edit_base_sales = st.text_input(
                                    "基礎売上（再計算する場合は再検索してください。手入力での修正も可能です）",
                                    value=_v("base_sales"), key=f"cx_re_base_sales_{row_id}_{row_sig}"
                                )
                                edit_reason = st.text_area("解約理由", value=_v("reason"), key=f"cx_re_reason_{row_id}_{row_sig}")
                                edit_contact = st.text_input("連絡担当者様", value=_v("contact_person"), key=f"cx_re_contact_{row_id}_{row_sig}")
                                edit_collection_date = st.text_input("回収日", value=_v("collection_date"), key=f"cx_re_collection_date_{row_id}_{row_sig}")
                                edit_collection_route = st.text_input("回収ルート", value=_v("collection_route"), key=f"cx_re_collection_route_{row_id}_{row_sig}")
                                edit_comment = st.text_area("特記事項", value=_v("comment"), key=f"cx_re_comment_{row_id}_{row_sig}")

                                btn_resubmit = st.form_submit_button(
                                    "🔄 修正して再申請", type="primary",
                                    disabled=st.session_state[cx_re_submitting_key],
                                )
                                btn_withdraw = st.form_submit_button(
                                    "🗑️ 削除（この申請を取り下げる）",
                                    disabled=st.session_state[cx_re_submitting_key],
                                )

                                if btn_resubmit:
                                    if not edit_cust_code.strip() or not edit_reason.strip() or not edit_contact.strip():
                                        st.error("⚠️ 「顧客コード」「解約理由」「連絡担当者様」は必須項目です。")
                                    else:
                                        st.session_state[cx_re_submitting_key] = True
                                        try:
                                            re_now_str = datetime.now(JST).strftime("%Y/%m/%d %H:%M:%S")
                                            if is_self_approving_applicant():
                                                re_status_sign, re_approval_time, re_approval_comment = (
                                                    edit_applicant, re_now_str, "権限者本人の再申請のため管理職チェック不要"
                                                )
                                                re_rejector_name, re_reject_date = "", ""
                                            else:
                                                re_status_sign, re_approval_time, re_approval_comment = "申請中", "", ""
                                                re_rejector_name, re_reject_date = rejector_name, reject_date

                                            updated_row = [
                                                _v("timestamp"), edit_applicant, edit_cust_code, edit_cust_name,
                                                edit_store_name, edit_store_code,
                                                edit_base_sales, edit_reason, edit_contact,
                                                edit_collection_date, edit_collection_route, edit_comment,
                                                re_status_sign, re_approval_time, re_approval_comment,
                                                re_rejector_name, re_reject_date,
                                            ]

                                            payload = {
                                                "action": "RESUBMIT_CANCEL_CHANGE",
                                                "target_sheet_url": CX_TARGET_SHEET_URL,
                                                "row_index": row_id,
                                                "updated_row": updated_row
                                            }
                                            with st.spinner("送信しています..."):
                                                res = post_to_gas(payload)
                                        finally:
                                            st.session_state[cx_re_submitting_key] = False

                                        if res.get("status") == "success":
                                            if rejector_name:
                                                send_staff_comment(
                                                    "解約", edit_cust_code, edit_cust_name, rejector_name,
                                                    "差戻しを修正し、再申請しました。",
                                                    st.session_state.get("user_name", ""),
                                                )
                                            st.toast("再申請が完了しました！")
                                            time.sleep(1)
                                            st.rerun()
                                        else:
                                            st.error(f"処理に失敗しました: {res.get('message')}")

                                elif btn_withdraw:
                                    st.session_state[cx_re_submitting_key] = True
                                    try:
                                        withdrawn_row = [
                                            _v("timestamp"), _v("applicant"), _v("cust_code"), _v("cust_name"),
                                            _v("store_name"), _v("store_code"),
                                            _v("base_sales"), _v("reason"), _v("contact_person"),
                                            _v("collection_date"), _v("collection_route"), _v("comment"),
                                            "削除", datetime.now(JST).strftime("%Y/%m/%d %H:%M:%S"), "",
                                            rejector_name, reject_date,
                                        ]

                                        payload = {
                                            "action": "DELETE_CANCEL_CHANGE",
                                            "target_sheet_url": CX_TARGET_SHEET_URL,
                                            "row_index": row_id,
                                            "updated_row": withdrawn_row,
                                        }
                                        with st.spinner("処理中..."):
                                            res = post_to_gas(payload)
                                    finally:
                                        st.session_state[cx_re_submitting_key] = False

                                    if res.get("status") == "success":
                                        if rejector_name:
                                            send_staff_comment(
                                                "解約", _v("cust_code"), _v("cust_name"), rejector_name,
                                                "差し戻された申請を削除（取り下げ）しました。",
                                                st.session_state.get("user_name", ""),
                                            )
                                        st.toast("削除しました。")
                                        time.sleep(1)
                                        st.rerun()
                                    else:
                                        st.error(f"削除に失敗しました: {res.get('message')}")
            else:
                st.info("現在、差戻しデータはありません。")
        except Exception as e:
            st.error(f"データ取得エラー: {e}")

    # ==========================================
    # TAB 2: 管理職チェック
    # ==========================================
    if 1 in _tab_map:
        render_tab_body("cancel", 1, _tab_map[1], _tab1_body, CX_TARGET_SHEET_CSV, CX_DEST_SHEET_CSV, eager=True)
    def _tab2_body():
        st.subheader("🔍 管理職チェック")
        render_tab2_notifications_section(CX_MODE_NAME)
        render_tab2_own_approvals_section(
            CX_MODE_NAME, CX_COL, CX_TARGET_SHEET_CSV, CX_TARGET_SHEET_URL, "RESUBMIT_CANCEL_CHANGE",
        )
        try:
            df = read_csv_cached(CX_TARGET_SHEET_CSV)
            if not df.empty and len(df.columns) > CX_COL["status_sign"]:
                pending_df = df[df.iloc[:, CX_COL["status_sign"]].astype(str).str.strip() == "申請中"]
                render_section_pending_banner("承認待ち", len(pending_df))
                if pending_df.empty:
                    st.info("現在、未承認の申請はありません。")
                else:
                    st.warning(f"承認待ちデータ: **{len(pending_df)} 件**")
                    for idx, row in pending_df.iloc[::-1].iterrows():
                        row_id = idx + 2

                        def _v(col_key, r=row):
                            i = CX_COL[col_key]
                            return str(r.iloc[i]) if len(r) > i and pd.notna(r.iloc[i]) else ""

                        with st.expander(f"⏳ 【承認待ち】{_v('cust_name')}（{_v('cust_code')}） | 行: {row_id}"):
                            cx_mgr_submitting_key = f"cx_mgr_submitting_{row_id}"
                            if cx_mgr_submitting_key not in st.session_state:
                                st.session_state[cx_mgr_submitting_key] = False

                            with st.form(key=f"cx_mgr_edit_form_{row_id}"):
                                st.form_submit_button("（Enterキー無効化用）", disabled=True, use_container_width=True)

                                st.write("**📋 入力情報（修正可能）**")

                                m1_1, m1_2, m1_3 = st.columns(3)
                                edit_ccode = m1_1.text_input("顧客コード", value=_v("cust_code"), key=f"cx_m_ccode_{row_id}")
                                edit_cname = m1_2.text_input("顧客名", value=_v("cust_name"), key=f"cx_m_cname_{row_id}")
                                edit_scode = m1_3.text_input("加盟店コード", value=_v("store_code"), key=f"cx_m_scode_{row_id}")

                                m2_1, m2_2 = st.columns(2)
                                edit_sname = m2_1.text_input("加盟店", value=_v("store_name"), key=f"cx_m_sname_{row_id}")
                                edit_app = m2_2.text_input("担当者", value=_v("applicant"), key=f"cx_m_app_{row_id}")

                                edit_base_sales = st.text_input("基礎売上", value=_v("base_sales"), key=f"cx_m_base_sales_{row_id}")
                                edit_reason = st.text_area("解約理由", value=_v("reason"), key=f"cx_m_reason_{row_id}")
                                edit_contact = st.text_input("連絡担当者様", value=_v("contact_person"), key=f"cx_m_contact_{row_id}")
                                edit_collection_date = st.text_input("回収日", value=_v("collection_date"), key=f"cx_m_collection_date_{row_id}")
                                edit_collection_route = st.text_input("回収ルート", value=_v("collection_route"), key=f"cx_m_collection_route_{row_id}")
                                edit_comment = st.text_area("特記事項", value=_v("comment"), key=f"cx_m_comment_{row_id}")
                                mgr_comment = st.text_input("管理職コメント / 差戻し理由", key=f"cx_mgr_com_{row_id}")

                                col_app, col_rej, col_del = st.columns(3)
                                btn_approve = col_app.form_submit_button(
                                    "✅ 承認（変更内容を反映）", type="primary", use_container_width=True,
                                    disabled=st.session_state[cx_mgr_submitting_key],
                                )
                                btn_reject = col_rej.form_submit_button(
                                    "↩️ 差戻し", use_container_width=True,
                                    disabled=st.session_state[cx_mgr_submitting_key],
                                )
                                btn_delete = col_del.form_submit_button(
                                    "🗑️ 削除", use_container_width=True,
                                    disabled=st.session_state[cx_mgr_submitting_key],
                                )

                                mgr_name = st.session_state["user_name"]
                                now_str = datetime.now(JST).strftime("%Y/%m/%d %H:%M:%S")

                                if btn_approve and (
                                    not edit_ccode.strip() or not edit_reason.strip()
                                    or not edit_contact.strip()
                                ):
                                    st.error("⚠️ 「顧客コード」「解約理由」「連絡担当者様」は必須項目です。入力してください。")
                                elif btn_approve or btn_reject or btn_delete:
                                    st.session_state[cx_mgr_submitting_key] = True
                                    try:
                                        updated_row = [
                                            _v("timestamp"), edit_app, edit_ccode, edit_cname,
                                            edit_sname, edit_scode,
                                            edit_base_sales, edit_reason, edit_contact,
                                            edit_collection_date, edit_collection_route, edit_comment
                                        ]

                                        action_type = ""
                                        if btn_approve:
                                            action_type = "APPROVE_CANCEL_CHANGE"
                                            updated_row.extend([mgr_name, now_str, mgr_comment, "", ""])
                                        elif btn_reject:
                                            action_type = "REJECT_CANCEL_CHANGE"
                                            updated_row.extend(["差戻し", now_str, mgr_comment, mgr_name, now_str])
                                        elif btn_delete:
                                            action_type = "DELETE_CANCEL_CHANGE"
                                            updated_row.extend(["削除", now_str, mgr_comment, "", ""])

                                        payload = {
                                            "action": action_type,
                                            "target_sheet_url": CX_TARGET_SHEET_URL,
                                            "row_index": row_id,
                                            "updated_row": updated_row
                                        }
                                        with st.spinner("処理中..."):
                                            res = post_to_gas(payload)
                                    finally:
                                        st.session_state[cx_mgr_submitting_key] = False

                                    if res.get("status") == "success":
                                        # 💡 差戻しの場合、申請者本人にも気付けるよう通知する
                                        # （以前は承認者・業務担当には通知が届いても、申請者
                                        # 自身は画面を開いて確認しない限り気付けなかった）。
                                        if btn_reject and edit_app.strip():
                                            send_staff_comment(
                                                CX_MODE_NAME, edit_ccode, edit_cname, edit_app.strip(),
                                                f"【管理職による差戻し】{mgr_comment}" if mgr_comment.strip() else "管理職により差し戻されました。内容をご確認のうえ、再申請してください。",
                                                mgr_name,
                                            )
                                        st.toast("処理が完了しました！")
                                        time.sleep(1)
                                        st.rerun()
                                    else:
                                        st.error(f"処理に失敗しました: {res.get('message')}")
            else:
                st.info("現在、未承認の申請はありません。")
        except Exception as e:
            st.error(f"データ取得エラー: {e}")

    # ==========================================
    # TAB 3: 業務担当メンテナンス処理
    # ==========================================
    if 2 in _tab_map:
        render_tab_body("cancel", 2, _tab_map[2], _tab2_body, CX_TARGET_SHEET_CSV, CX_DEST_SHEET_CSV)
    def _tab3_body():
        st.subheader("🚚 業務担当メンテナンス処理")
        render_tab3_own_transfers_section(
            CX_MODE_NAME, CX_COL, CX_DEST_SHEET_CSV, CX_TARGET_SHEET_CSV,
            CX_TARGET_SHEET_URL, CX_DEST_SHEET_URL,
            "APPROVE_CANCEL_CHANGE", "REJECT_CANCEL_CHANGE", "UPDATE_CANCEL_CHECK",
        )
        try:
            df = read_csv_cached(CX_TARGET_SHEET_CSV)

            if df.empty or len(df.columns) <= CX_COL["status_sign"]:
                st.info("現在、処理可能なデータはありません。")
            else:
                status_series = df.iloc[:, CX_COL["status_sign"]].astype(str).str.strip()
                approved_df = df[
                    (~df.iloc[:, CX_COL["status_sign"]].isna()) &
                    (~status_series.isin(["", "申請中", "差戻し", "削除", "業務転記済", "nan"]))
                ]
                # 💡 権限者本人の申請（管理職チェック不要）は承認日の17時以降に表示する
                approved_df = approved_df[~self_approval_hidden_mask(approved_df, CX_COL["status_sign"])]
                render_section_pending_banner("メンテナンス処理", len(approved_df))

                if approved_df.empty:
                    st.info("現在、業務引き継ぎ待ちの承認済みデータはありません。")
                else:
                    st.success(f"📋 未承認のデータ: **{len(approved_df)} 件**")

                    for idx, row in approved_df.iloc[::-1].iterrows():
                        row_id = idx + 2
                        # 💡 row_sigはこの行の内容のハッシュ。業務担当が入力欄にコメント等を入力したまま、
                        #    承認取り消し→再承認（内容の上書き）や転記取り消しが行われるとrow_idは使い回されるため、
                        #    keyがrow_idだけだと前回入力したコメント・差戻し理由や古い表示内容、重複転記確認の
                        #    保留状態（古い転記内容）が残り続ける不具合があった（ルート変更・TAB1で先に対応済みの手法）。
                        #    内容が変わるたびにrow_sigも変わるので、keyに含めることで最新の内容で初期化される。
                        row_sig = hashlib.md5(
                            "|".join(
                                "" if pd.isna(row.iloc[i]) else str(row.iloc[i])
                                for i in range(len(row))
                            ).encode("utf-8")
                        ).hexdigest()[:8]

                        def _v(col_key, r=row):
                            i = CX_COL[col_key]
                            return str(r.iloc[i]) if len(r) > i and pd.notna(r.iloc[i]) else ""

                        mgr_name = _v("status_sign")

                        with st.expander(f"🟢【{_v('cust_name')}（{_v('cust_code')}）】 承認者: {mgr_name}"):
                            render_internal_note(_v("approval_comment"))
                            st.write("**📋 申請内容**")

                            o1_c1, o1_c2, o1_c3 = st.columns(3)
                            o1_c1.text_input("顧客コード", value=_v("cust_code"), disabled=True, key=f"cx_v_ccode_{row_id}_{row_sig}")
                            o1_c2.text_input("顧客名", value=_v("cust_name"), disabled=True, key=f"cx_v_cname_{row_id}_{row_sig}")
                            o1_c3.text_input("加盟店コード", value=_v("store_code"), disabled=True, key=f"cx_v_scode_{row_id}_{row_sig}")

                            o2_c1, o2_c2 = st.columns(2)
                            o2_c1.text_input("加盟店", value=_v("store_name"), disabled=True, key=f"cx_v_sname_{row_id}_{row_sig}")
                            o2_c2.text_input("担当者", value=_v("applicant"), disabled=True, key=f"cx_v_app_{row_id}_{row_sig}")

                            o3_c1, o3_c2 = st.columns(2)
                            o3_c1.text_input("基礎売上", value=_cc_format_yen(_v("base_sales")), disabled=True, key=f"cx_v_base_sales_{row_id}_{row_sig}")
                            o3_c2.text_input("回収日", value=_v("collection_date"), disabled=True, key=f"cx_v_collection_date_{row_id}_{row_sig}")

                            reason_val = _v("reason")
                            contact_val = _v("contact_person")
                            route_val = _v("collection_route")
                            comment_val = _v("comment")
                            if reason_val.strip() or contact_val.strip() or route_val.strip() or comment_val.strip():
                                st.write("---")
                                if reason_val.strip():
                                    st.text_area("解約理由", value=reason_val, disabled=True, key=f"cx_v_reason_{row_id}_{row_sig}")
                                if contact_val.strip():
                                    st.text_input("連絡担当者様", value=contact_val, disabled=True, key=f"cx_v_contact_{row_id}_{row_sig}")
                                if route_val.strip():
                                    st.text_input("回収ルート", value=route_val, disabled=True, key=f"cx_v_route_{row_id}_{row_sig}")
                                if comment_val.strip():
                                    st.text_area("特記事項", value=comment_val, disabled=True, key=f"cx_v_comment_{row_id}_{row_sig}")

                            render_duplicate_transfer_guard(
                                f"cx_dup_pending_{row_id}_{row_sig}", row, row_id, CX_COL,
                                CX_TARGET_SHEET_URL, "APPROVE_CANCEL_CHANGE",
                                dest_sheet_url=CX_DEST_SHEET_URL, update_check_action="UPDATE_CANCEL_CHECK",
                            )

                            with st.form(key=f"cx_transfer_form_{row_id}_{row_sig}"):
                                st.form_submit_button("（Enterキー無効化用）", disabled=True, use_container_width=True)

                                staff_comment_val = st.text_area(
                                    "💬 申請者への連絡コメント（任意・差戻しにはなりません）", key=f"cx_staff_comment_{row_id}_{row_sig}",
                                    placeholder="転記時に申請者へ伝えたい連絡事項があれば入力してください",
                                )
                                op_reject_reason = st.text_input("⚠️ 差戻し理由（※業務側で不備がある場合のみ入力）", key=f"cx_op_rej_reason_{row_id}_{row_sig}")

                                col_trans, col_rej = st.columns(2)
                                btn_transfer = col_trans.form_submit_button("📋 別シートへ出力・転記", type="primary", use_container_width=True)
                                btn_op_reject = col_rej.form_submit_button("↩️ 申請者へ差戻し", use_container_width=True)

                                action_time = datetime.now(JST).strftime("%Y/%m/%d %H:%M:%S")
                                op_user = st.session_state["user_name"]

                                if btn_transfer:
                                    # 💡 二重クリックや複数人の同時操作で同じ申請がDEST_SHEETに
                                    #    重複登録されるのを防ぐ（印刷時に同じ顧客が複数スロットに
                                    #    表示される不具合の原因だった）。転記直前に最新状態を読み直す。
                                    clear_sheet_cache(CX_TARGET_SHEET_CSV, CX_DEST_SHEET_CSV)
                                    clean_base_row = [
                                        "" if pd.isna(row.iloc[i]) else str(row.iloc[i])
                                        for i in range(CX_COL["status_sign"] + 3)
                                    ]
                                    if staff_comment_val.strip():
                                        _note = f"【業務担当】{staff_comment_val.strip()}"
                                        _orig_note = clean_base_row[CX_COL["approval_comment"]]
                                        clean_base_row[CX_COL["approval_comment"]] = (
                                            f"{_orig_note}\n{_note}" if _orig_note.strip() else _note
                                        )
                                    transfer_row = clean_base_row + [action_time, op_user]

                                    if is_already_transferred(CX_DEST_SHEET_CSV, CX_COL, _v("cust_code"), _v("timestamp")):
                                        st.session_state[f"cx_dup_pending_{row_id}_{row_sig}"] = True
                                        st.session_state[f"cx_dup_pending_{row_id}_{row_sig}_destrow"] = find_already_transferred_row_id(
                                            CX_DEST_SHEET_CSV, CX_COL, _v("cust_code"), _v("timestamp")
                                        )
                                        st.session_state[f"cx_dup_pending_{row_id}_{row_sig}_transferrow"] = transfer_row
                                        st.rerun()
                                    else:
                                        payload = {
                                            "action": "TRANSFER_CANCEL_TO_OPERATOR",
                                            "target_sheet_url": CX_TARGET_SHEET_URL,
                                            "dest_sheet_url": CX_DEST_SHEET_URL,
                                            "row_index": row_id,
                                            "transfer_row": transfer_row,
                                            "status_col": CX_COL["status_sign"] + 1,
                                        }

                                        with st.spinner("業務シートへ転記中..."):
                                            res = post_to_gas(payload)
                                            if res.get("status") == "success":
                                                clear_sheet_cache(CX_TARGET_SHEET_CSV, CX_DEST_SHEET_CSV)
                                                if staff_comment_val.strip():
                                                    send_staff_comment(
                                                        mode_name="解約",
                                                        cust_code=_v("cust_code"), cust_name=_v("cust_name"),
                                                        applicant=_v("applicant"),
                                                        comment=staff_comment_val,
                                                        staff_name=op_user,
                                                        extra_recipient=mgr_name,
                                                    )
                                                st.toast("🎉 業務用スプレッドシートへの転記が完了しました！", icon="🎉")
                                                time.sleep(1)
                                                st.rerun()
                                            else:
                                                st.error(f"転記失敗: {res.get('message')}")

                                elif btn_op_reject:
                                    if not op_reject_reason.strip():
                                        st.error("⚠️ 差戻しを行う場合は「差戻し理由」を入力してください。")
                                    else:
                                        base_data = [
                                            "" if pd.isna(row.iloc[i]) else str(row.iloc[i])
                                            for i in range(CX_COL["status_sign"])
                                        ]
                                        # 💡 TAB2・TAB4の差戻しと同様に、差し戻した担当者名・差戻し日時（status_sign+3,+4）も記録する。
                                        #    以前は書いておらず、前回の差戻しの古い値が残ったり空欄のままになり、再申請時の通知先や
                                        #    「差戻し一覧」の表示（差し戻した人・再送／削除の判定）が正しくならなかった。
                                        final_reject_row = base_data + ["差戻し", action_time, op_reject_reason, op_user, action_time]

                                        payload = {
                                            "action": "REJECT_CANCEL_CHANGE",
                                            "target_sheet_url": CX_TARGET_SHEET_URL,
                                            "row_index": row_id,
                                            "updated_row": final_reject_row
                                        }

                                        res = post_to_gas(payload)
                                        if res.get("status") == "success":
                                            clear_sheet_cache(CX_TARGET_SHEET_CSV, CX_DEST_SHEET_CSV)
                                            # 💡 差戻しの場合、申請者本人にも気付けるよう通知する。
                                            applicant_name = _v("applicant")
                                            if applicant_name.strip():
                                                send_staff_comment(
                                                    CX_MODE_NAME, _v("cust_code"), _v("cust_name"), applicant_name.strip(),
                                                    f"【業務担当による差戻し】{op_reject_reason}",
                                                    op_user,
                                                )
                                            st.toast("申請を差し戻しました。", icon="↩️")
                                            time.sleep(1)
                                            st.rerun()
                                        else:
                                            st.error(f"差戻し失敗: {res.get('message')}")

        except Exception as e:
            st.error(f"データ取得エラー: {e}")

    # ==========================================
    # TAB 4: メンテナンスチェック画面
    # ==========================================
    if 3 in _tab_map:
        render_tab_body("cancel", 3, _tab_map[3], _tab3_body, CX_TARGET_SHEET_CSV, CX_DEST_SHEET_CSV)
    def _tab4_body():
        st.subheader("✅ メンテナンスチェック画面")
        render_tab4_own_checks_section(
            CX_MODE_NAME, CX_COL, CX_DEST_SHEET_CSV, CX_DEST_SHEET_URL, "UPDATE_CANCEL_CHECK",
        )

        try:
            df_dest = read_csv_cached(CX_DEST_SHEET_CSV)

            if df_dest.empty:
                st.info("現在、チェック対象のデータ（転記済みデータ）はありません。")
            else:
                if len(df_dest.columns) > CX_COL["check_time"]:
                    _unchecked_count = int((df_dest.iloc[:, CX_COL["check_time"]].fillna("").astype(str).str.strip() == "").sum())
                else:
                    _unchecked_count = 0
                render_section_pending_banner("メンテナンスチェック", _unchecked_count)

                show_checked = st.checkbox("✅ チェック済みのデータも表示する", value=False, key="cx_chk_show_checked")

                if not show_checked and len(df_dest.columns) > CX_COL["check_time"]:
                    unchecked_mask = df_dest.iloc[:, CX_COL["check_time"]].fillna("").astype(str).str.strip() == ""
                    df_dest = df_dest[unchecked_mask]

                if df_dest.empty:
                    st.info("チェック待ちのデータはありません（すべてチェック済みです）。上のチェックボックスでチェック済みも表示できます。")
                else:
                    st.success(f"📋 チェック対象データ: **{len(df_dest)} 件**")

                col_sort1, col_sort2 = st.columns([3, 1])
                sort_store = col_sort1.checkbox("🏪 加盟店別（店舗名）で並び替える", value=False, key="cx_chk_sort_store")
                sort_order = col_sort2.selectbox("並び順", ["昇順 (あ〜わ)", "降順 (わ〜あ)"], index=0, key="cx_chk_sort_order", label_visibility="collapsed")

                df_display = df_dest.copy()
                if sort_store:
                    store_col_idx = CX_COL["store_name"]
                    if len(df_display.columns) > store_col_idx:
                        is_ascending = (sort_order == "昇順 (あ〜わ)")
                        df_display["_sort_store"] = df_display.iloc[:, store_col_idx].fillna("")
                        df_display = df_display.sort_values(by="_sort_store", ascending=is_ascending)

                for idx, row in df_display.iterrows():
                    row_id = idx + 2

                    def _v(col_key, r=row):
                        i = CX_COL[col_key]
                        return str(r.iloc[i]) if len(r) > i and pd.notna(r.iloc[i]) else ""

                    mgr_name_val = _v("status_sign") or "不明"
                    op_user_val = _v("process_user") or "不明"
                    checked_time_val = _v("check_time")
                    checked_user_val = _v("check_user")

                    expander_label = f"📌 {_v('cust_name')}（{_v('cust_code')}） | 加盟店: {_v('store_name') or '未設定'}"
                    if checked_time_val:
                        expander_label += " ✅【チェック済み】"

                    with st.expander(expander_label):
                        render_internal_note(_v("approval_comment"))
                        with st.form(key=f"cx_check_form_{row_id}"):
                            st.form_submit_button("（Enterキー無効化用）", disabled=True, use_container_width=True)

                            st.write("**📋 登録内容詳細**")
                            c1, c2, c3 = st.columns(3)
                            c1.text_input("顧客コード", value=_v("cust_code"), disabled=True, key=f"cx_chk_ccode_{row_id}")
                            c2.text_input("顧客名", value=_v("cust_name"), disabled=True, key=f"cx_chk_cname_{row_id}")
                            c3.text_input("加盟店コード", value=_v("store_code"), disabled=True, key=f"cx_chk_scode_{row_id}")

                            c4, c5 = st.columns(2)
                            c4.text_input("加盟店", value=_v("store_name"), disabled=True, key=f"cx_chk_sname_{row_id}")
                            c5.text_input("担当者", value=_v("applicant"), disabled=True, key=f"cx_chk_app_{row_id}")

                            c6, c7 = st.columns(2)
                            c6.text_input("基礎売上", value=_cc_format_yen(_v("base_sales")), disabled=True, key=f"cx_chk_base_sales_{row_id}")
                            c7.text_input("処理者", value=op_user_val, disabled=True, key=f"cx_chk_op_{row_id}")

                            c8, c9 = st.columns(2)
                            c8.text_input("承認者", value=mgr_name_val, disabled=True, key=f"cx_chk_mgr_{row_id}")
                            c9.text_input("回収日", value=_v("collection_date"), disabled=True, key=f"cx_chk_collection_date_{row_id}")

                            if checked_time_val:
                                st.info(f"✅ 直近のチェック日時: {checked_time_val} （チェック者: {checked_user_val}）")

                            reason_val = _v("reason")
                            contact_val = _v("contact_person")
                            route_val = _v("collection_route")
                            comment_val = _v("comment")
                            if reason_val.strip() or contact_val.strip() or route_val.strip() or comment_val.strip():
                                st.write("---")
                                if reason_val.strip():
                                    st.text_area("解約理由", value=reason_val, disabled=True, key=f"cx_chk_reason_{row_id}")
                                if contact_val.strip():
                                    st.text_input("連絡担当者様", value=contact_val, disabled=True, key=f"cx_chk_contact_{row_id}")
                                if route_val.strip():
                                    st.text_input("回収ルート", value=route_val, disabled=True, key=f"cx_chk_route_{row_id}")
                                if comment_val.strip():
                                    st.text_area("特記事項", value=comment_val, disabled=True, key=f"cx_chk_comment_{row_id}")

                            st.write("---")
                            st.write("⚠️ **差戻しを行う場合の設定**")
                            r_col1, r_col2 = st.columns(2)
                            reject_target = r_col1.selectbox("差戻し先を選択", ["業務担当", "申請者"], key=f"cx_chk_rej_target_{row_id}")
                            reject_reason = r_col2.text_input("差戻し理由", key=f"cx_chk_rej_reason_{row_id}")

                            col_ok, col_ng = st.columns(2)
                            btn_checked_ok = col_ok.form_submit_button("✅ チェック完了（確認済み）", type="primary", use_container_width=True)
                            btn_checked_reject = col_ng.form_submit_button("↩️ 指定先へ差戻し", use_container_width=True)

                            if btn_checked_ok:
                                check_time = datetime.now(JST).strftime("%Y/%m/%d %H:%M:%S")
                                checker_name = st.session_state["user_name"]

                                clean_base_row = ["" if pd.isna(row.iloc[i]) else str(row.iloc[i]) for i in range(len(row))]
                                while len(clean_base_row) < CX_COL["check_user"] + 1:
                                    clean_base_row.append("")

                                clean_base_row[CX_COL["check_time"]] = check_time
                                clean_base_row[CX_COL["check_user"]] = checker_name
                                # ※ print_time列（印刷済）はここでは触らない。既存の値を保持する。

                                payload = {
                                    "action": "UPDATE_CANCEL_CHECK",
                                    "target_sheet_url": CX_DEST_SHEET_URL,
                                    "row_index": row_id,
                                    "updated_row": clean_base_row
                                }

                                res = post_to_gas(payload)
                                if res.get("status") == "success":
                                    clear_sheet_cache(CX_TARGET_SHEET_CSV, CX_DEST_SHEET_CSV)
                                    st.toast(f"行 {row_id} のメンテナンスチェックを完了しました！", icon="✅")
                                    time.sleep(1)
                                    st.rerun()
                                else:
                                    st.error(f"更新失敗: {res.get('message')}")

                            elif btn_checked_reject:
                                if not reject_reason.strip():
                                    st.error("⚠️ 差戻しを行う場合は「差戻し理由」を入力してください。")
                                else:
                                    ok, msg = handle_tab4_reject(
                                        row, row_id, reject_target, reject_reason,
                                        st.session_state["user_name"],
                                        CX_COL, CX_TARGET_SHEET_CSV, CX_TARGET_SHEET_URL, CX_DEST_SHEET_URL,
                                        "APPROVE_CANCEL_CHANGE", "REJECT_CANCEL_CHANGE", "UPDATE_CANCEL_CHECK",
                                        CX_MODE_NAME,
                                    )
                                    if ok:
                                        clear_sheet_cache(CX_TARGET_SHEET_CSV, CX_DEST_SHEET_CSV)
                                        st.toast(msg, icon="↩️")
                                        time.sleep(1)
                                        st.rerun()
                                    else:
                                        st.error(msg)

        except Exception as e:
            st.error(f"データ読み込みエラー: {e}")

    # ==========================================
    # TAB 5: 加盟店別 印刷
    # ==========================================
    if 4 in _tab_map:
        render_tab_body("cancel", 4, _tab_map[4], _tab4_body, CX_TARGET_SHEET_CSV, CX_DEST_SHEET_CSV)
    def _tab5_body():
        st.subheader("🖨️ 加盟店別 印刷")
        render_tab5_own_prints_section(CX_MODE_NAME, CX_COL, CX_DEST_SHEET_CSV, CX_DEST_SHEET_URL, "UPDATE_CANCEL_CHECK")

        try:
            df_print = read_csv_cached(CX_DEST_SHEET_CSV)

            if df_print.empty:
                st.info("現在、印刷対象のデータはありません。")
            else:
                # TAB4で「✅ チェック完了」になったデータだけを対象にする
                if len(df_print.columns) > CX_COL["check_time"]:
                    checked_mask = df_print.iloc[:, CX_COL["check_time"]].fillna("").astype(str).str.strip() != ""
                    df_print = df_print[checked_mask]

                # すでに印刷済み（印刷日時が入っている行）は印刷画面に出さない
                if len(df_print.columns) > CX_COL["print_time"]:
                    not_printed_mask = df_print.iloc[:, CX_COL["print_time"]].fillna("").astype(str).str.strip() == ""
                    df_print = df_print[not_printed_mask]

                render_section_pending_banner("印刷", len(df_print))

                if df_print.empty:
                    st.info("印刷対象のデータがありません（TAB4でチェック未完了、またはすでに印刷済みです）。")
                else:
                    store_col_idx = CX_COL["store_name"]
                    df_print["_store_name"] = df_print.iloc[:, store_col_idx].fillna("未設定の加盟店")
                    stores = sorted(df_print["_store_name"].unique())

                    selected_store = st.selectbox("🖨️ 印刷する加盟店を選択してください", stores, key="cx_print_store_select")

                    if selected_store:
                        store_df = df_print[df_print["_store_name"] == selected_store]
                        total_records = len(store_df)

                        st.info(f"🏪 加盟店: **{selected_store}** （未印刷のチェック完了済みデータ: {total_records} 件）※1ページに最大{len(CX_PRINT_BASE_ROWS)}件まで配置されます。")

                        def build_cx_record(r_row):
                            """行データを、印刷フォーマットのラベルに沿って取り出す"""
                            def _f(col_key):
                                i = CX_COL[col_key]
                                return str(r_row.iloc[i]) if len(r_row) > i and pd.notna(r_row.iloc[i]) else ""

                            manager = _f("status_sign") or "未確認"
                            operator = _f("process_user") or st.session_state["user_name"]
                            contact = _f("contact_person")
                            contact_disp = f"{contact} 様" if contact.strip() else ""
                            raw_cname = _f("cust_name")
                            cust_name_disp = f"{raw_cname} 様" if raw_cname.strip() else ""

                            return {
                                "store_code": _f("store_code"), "cust_name": cust_name_disp,
                                "manager": manager, "operator": operator,
                                "reason": _f("reason") or "特になし",
                                "collection_date": _f("collection_date"),
                                "collection_route": _f("collection_route"),
                                "contact_disp": contact_disp,
                                "base_sales_disp": _cc_format_yen(_f("base_sales")) or "0円",
                                "comment": _f("comment") or "特記事項なし",
                            }

                        def cx_cells_for_record(rec):
                            """1件分のデータを、base_row行目を起点にした「行オフセット・列・値」のリストに変換する。
                            指定されていないセル（行・列）はテンプレート側の固定内容として一切触らない。
                            A/B/D/E(+0)=加盟店コード/顧客名(結合B:C)/責任者確認/処理者,
                            A(+2、A:E結合)=解約理由,
                            A(+4)=回収日, B(+4)=回収ルート, C(+4)=連絡担当者様, D(+4、D:E結合)=基礎金額,
                            A(+6、A:E結合)=特記事項"""
                            if not rec:
                                rec = {k: "" for k in [
                                    "store_code", "cust_name", "manager", "operator",
                                    "reason", "collection_date", "collection_route",
                                    "contact_disp", "base_sales_disp", "comment",
                                ]}
                            return [
                                {"offset": 0, "col": 1, "value": rec["store_code"]},
                                {"offset": 0, "col": 2, "value": rec["cust_name"]},
                                {"offset": 0, "col": 4, "value": rec["manager"]},
                                {"offset": 0, "col": 5, "value": rec["operator"]},
                                {"offset": 2, "col": 1, "value": rec["reason"]},
                                {"offset": 4, "col": 1, "value": rec["collection_date"]},
                                {"offset": 4, "col": 2, "value": rec["collection_route"]},
                                {"offset": 4, "col": 3, "value": rec["contact_disp"]},
                                {"offset": 4, "col": 4, "value": rec["base_sales_disp"]},
                                {"offset": 6, "col": 1, "value": rec["comment"]},
                            ]

                        chunk_size = len(CX_PRINT_BASE_ROWS)
                        chunks = [store_df.iloc[i:i + chunk_size] for i in range(0, total_records, chunk_size)]

                        for page_idx, chunk in enumerate(chunks):
                            st.markdown(f"#### 📄 ページ {page_idx + 1} / {len(chunks)}")

                            c1_value = f"{selected_store} 様"
                            blocks = []
                            preview_records = []
                            page_row_ids = [int(idx) + 2 for idx in chunk.index]
                            # 💡 GAS側で行ズレ（シートの非表示行・フィルタでCSVの行位置がずれる）を検出・補正
                            #    できるよう、各行のタイムスタンプ（A列）も一緒に送る
                            page_row_keys = ["" if pd.isna(v) else str(v) for v in chunk.iloc[:, 0]]

                            for slot, base_row in enumerate(CX_PRINT_BASE_ROWS):
                                rec = build_cx_record(chunk.iloc[slot]) if slot < len(chunk) else None
                                if rec:
                                    preview_records.append(rec)
                                blocks.append({"start_row": base_row, "cells": cx_cells_for_record(rec)})

                            with st.expander(f"プレビューを見る（{len(preview_records)} 件）"):
                                for r_i, rec in enumerate(preview_records):
                                    st.write(f"**[{r_i + 1}件目] 加盟店コード: {rec['store_code']} ／ 顧客名: {rec['cust_name']} ／ 責任者: {rec['manager']} ／ 処理者: {rec['operator']}**")
                                    st.caption(f"解約理由: {rec['reason']}")
                                    st.caption(f"回収日: {rec['collection_date']} ｜ 回収ルート: {rec['collection_route']} ｜ 連絡担当者様: {rec['contact_disp']} ｜ 基礎売上: {rec['base_sales_disp']}")
                                    st.caption(f"特記事項: {rec['comment']}")

                            # 💡「反映」と「印刷済みにする」を別ボタンに分離し、実際に印刷（またはPDF保存）
                            #    したことをユーザー自身に確認してもらってから印刷済みマークを付ける
                            #    （以前は反映と同時に印刷済みマークを付けていたため、PDFのダウンロードに
                            #    失敗した場合や実際には印刷していない場合でも一覧から消えてしまっていた）。
                            pending_key = f"cx_print_pending_{selected_store}_{page_idx}"

                            if pending_key not in st.session_state:
                                if st.button("📥 反映してPDFを作成する", key=f"cx_print_sync_btn_{page_idx}", type="primary"):
                                    payload = {
                                        "action": "SYNC_PRINT_STORE_DATA",
                                        "print_sheet_url": CX_PRINT_SHEET_URL,
                                        "store_name": selected_store,
                                        "c1_value": c1_value,
                                        "blocks": blocks,
                                    }
                                    with st.spinner("印刷用スプレッドシートへ反映しています..."):
                                        res = post_to_gas(payload)

                                    if res.get("status") == "success":
                                        st.session_state[pending_key] = {
                                            "row_ids": page_row_ids,
                                            "row_keys": page_row_keys,
                                            "print_time": datetime.now(JST).strftime("%Y/%m/%d %H:%M:%S"),
                                        }
                                        st.rerun()
                                    else:
                                        st.error(f"反映に失敗しました: {res.get('message')}")
                            else:
                                st.success("✅ 印刷用スプレッドシートへの反映が完了しています。")
                                try:
                                    pdf_row_end = CX_PRINT_BASE_ROWS[len(chunk) - 1] + 6 if len(chunk) > 0 else 10
                                    with st.spinner("PDFを作成しています..."):
                                        pdf_res = requests.get(
                                            build_print_pdf_url(row_end=pdf_row_end, gid=CX_PRINT_SHEET_GID),
                                            timeout=30
                                        )
                                    content_type = pdf_res.headers.get("Content-Type", "")
                                    if pdf_res.status_code == 200 and "pdf" in content_type.lower():
                                        st.download_button(
                                            "📄 PDFをダウンロード",
                                            data=pdf_res.content,
                                            file_name=f"{selected_store}_cancel_p{page_idx + 1}.pdf",
                                            mime="application/pdf",
                                            key=f"cx_pdf_dl_{page_idx}",
                                        )
                                    else:
                                        st.warning(
                                            "アプリ上でのPDF取得に失敗しました（共有設定などが原因の可能性があります）。"
                                            f"[印刷用スプレッドシートを開く]({CX_PRINT_SHEET_URL}) から印刷（PDF保存）してください。"
                                        )
                                except Exception as pdf_e:
                                    st.warning(f"PDF作成中にエラーが発生しました: {pdf_e}")

                                st.info("🖨️ 印刷（またはPDF保存）が終わったら、下のボタンでこの一覧から消してください。")
                                col_done, col_cancel = st.columns(2)
                                if col_done.button("✅ 印刷済みにする（一覧から消す）", key=f"cx_print_done_btn_{page_idx}", type="primary"):
                                    pending = st.session_state[pending_key]
                                    mark_res = post_to_gas({
                                        "action": "MARK_PRINTED",
                                        "target_sheet_url": CX_DEST_SHEET_URL,
                                        "row_indices": pending["row_ids"],
                                        "row_keys": pending.get("row_keys", []),
                                        "print_time": pending["print_time"],
                                        "print_col": CX_COL["print_time"] + 1,
                                    })
                                    if mark_res.get("status") == "success":
                                        del st.session_state[pending_key]
                                        clear_sheet_cache(CX_TARGET_SHEET_CSV, CX_DEST_SHEET_CSV)
                                        st.rerun()
                                    else:
                                        st.error(f"印刷済みマークの更新に失敗しました: {mark_res.get('message')}")
                                if col_cancel.button("↩️ まだ印刷していない（反映をやり直す）", key=f"cx_print_cancel_btn_{page_idx}"):
                                    del st.session_state[pending_key]
                                    st.rerun()

        except Exception as e:
            st.error(f"データ読み込みエラー: {e}")
    if 5 in _tab_map:
        render_tab_body("cancel", 5, _tab_map[5], _tab5_body, CX_TARGET_SHEET_CSV, CX_DEST_SHEET_CSV)
    if 6 in _tab_map:
        render_tab_body("cancel", 6, _tab_map[6], _tab6_body, CX_TARGET_SHEET_CSV, CX_DEST_SHEET_CSV)
