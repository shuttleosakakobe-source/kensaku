"""「差戻し一覧」の「内容を見る」ボタンで開く画面。
申請したときの入力内容（各モードの申請フォームと同じ項目・並び、読み取り専用）と
差戻し理由を表示する。表示だけを行い、シートへの書き込みは一切しない。"""
import hashlib

import pandas as pd
import streamlit as st

from views.maint_common import STAFF_COMMENT_CSV, read_csv_cached
from views.order_view import ORDER_CHECK_COL
from views.route_view import ROUTE_COL
from views.contract_view import CC_COL, cc_extract_items, cc_render_items_readonly, _cc_format_yen
from views.spot_route_view import SR_COL
from views.delivery_qty_view import DQ_COL, dq_extract_items
from views.customer_balance_view import KZ_COL, kz_extract_items
from views.period_stop_view import PS_COL
from views.other_view import OT_COL
from views.cancel_view import CX_COL

# 💡 商品発注は基本項目もCOL辞書に無いため、表示に使う列だけをここで補う
_ORDER_COL = {
    **ORDER_CHECK_COL,
    "store_name": 4, "store_code": 5, "delivery_date": 6, "route_code": 7, "delivery_person": 8,
}

MODE_COLS = {
    "order": _ORDER_COL, "route": ROUTE_COL, "sroute": SR_COL, "dq": DQ_COL, "kz": KZ_COL,
    "ps": PS_COL, "cc": CC_COL, "ot": OT_COL, "cx": CX_COL,
}

# 差戻し理由の通知（STAFF_COMMENT_SHEET）は差戻しの直後に書き込まれるため、
# 差戻し日時からこの範囲内のものだけを「その差戻しの通知」とみなす
_NOTICE_BEFORE = pd.Timedelta(seconds=5)
_NOTICE_AFTER = pd.Timedelta(minutes=3)

# 管理職が理由を入力せずに差し戻したときの通知の文面（各モードのTAB2で送っている）
_NO_REASON_NOTICE = "管理職により差し戻されました"

_READONLY_CSS = """
    <style>
    div[data-testid="stTextInput"] input:disabled,
    div[data-testid="stTextArea"] textarea:disabled {
        -webkit-text-fill-color: #31333F !important;
        color: #31333F !important;
        opacity: 1 !important;
    }
    div[data-testid="stDialog"] [data-testid="stWidgetLabel"],
    div[data-testid="stDialog"] [data-testid="stWidgetLabel"] * {
        color: #31333F !important;
        opacity: 1 !important;
    }
    div[data-testid="stDialog"] div[data-testid="stText"] {
        font-size: 1.15rem !important;
    }
    </style>
"""


def _cell(row, idx):
    return str(row.iloc[idx]) if len(row) > idx and pd.notna(row.iloc[idx]) else ""


def find_reject_reason(row, mode_key, mode_name):
    """差戻し理由を返す。理由が入力されずに差し戻された場合は空文字、
    記録が見つからない場合はNoneを返す。
    💡 未処理の間は申請シートに理由が残っているが、再申請・取り下げをすると
    空欄に戻される。その場合は、差戻し時に申請者へ送った通知の文面から探す。"""
    col = MODE_COLS[mode_key]
    if _cell(row, col["status_sign"]).strip() == "差戻し":
        return _cell(row, col["approval_comment"]).strip()

    rejected_at = pd.to_datetime(_cell(row, col["reject_date"]), errors="coerce")
    if pd.isna(rejected_at):
        return None
    try:
        df = read_csv_cached(STAFF_COMMENT_CSV, header=None)
    except Exception:
        return None
    if df is None or df.empty or len(df.columns) < 7:
        return None

    def _col(i):
        return df.iloc[:, i].fillna("").astype(str).str.strip()

    sent_at = pd.to_datetime(_col(0), format="mixed", errors="coerce")
    matched = (
        (_col(1) == mode_name)
        & (_col(2) == _cell(row, col["cust_code"]).strip())
        & (_col(6) == _cell(row, col["rejector_name"]).strip())
        & _col(5).str.contains(f"差戻し】|{_NO_REASON_NOTICE}")
        & (sent_at >= rejected_at - _NOTICE_BEFORE)
        & (sent_at <= rejected_at + _NOTICE_AFTER)
    )
    if not matched.any():
        return None
    comment = _col(5).loc[sent_at[matched].idxmin()]
    return comment.partition("差戻し】")[2].strip()


def _render_request(row, mode_key, key_prefix):
    """申請フォームと同じ項目・並びで、申請内容を読み取り専用で表示する"""
    col = MODE_COLS[mode_key]

    def _v(name):
        return _cell(row, col[name])

    def _fields(*fields):
        for column, (label, name) in zip(st.columns(len(fields)), fields):
            column.text_input(label, value=_v(name), disabled=True, key=f"{key_prefix}_{name}")

    def _area(label, name):
        st.text_area(label, value=_v(name), disabled=True, key=f"{key_prefix}_{name}")

    def _items(items, labels):
        shown = False
        for n, item in enumerate(items):
            if not any(str(v).strip() for v in item.values()):
                continue
            shown = True
            for column, (label, field) in zip(st.columns(len(labels)), labels):
                column.text_input(
                    f"{label} {n + 1}", value=item[field], disabled=True, key=f"{key_prefix}_{field}_{n}",
                )
        if not shown:
            st.caption("商品情報が入力されていません。")

    st.write("**📋 入力情報**")
    _fields(("顧客コード", "cust_code"), ("顧客名", "cust_name"))
    _fields(("加盟店名", "store_name"), ("加盟店コード", "store_code"), ("担当者", "applicant"))

    if mode_key == "order":
        _fields(("ルートコード", "route_code"), ("納品日", "delivery_date"), ("納品者", "delivery_person"))
        st.write("**📦 発注商品**")
        items = [
            {field: _cell(row, 9 + n * 4 + i) for i, field in enumerate(("code", "qty", "price", "slip"))}
            for n in range(5)
        ]
        # 💡 伝票出力は商品が空の行にも初期値が入るため、商品コードの無い行は出さない
        _items(
            [item for item in items if item["code"].strip()],
            [("商品コード", "code"), ("数量", "qty"), ("単価", "price"), ("伝票出力", "slip")],
        )
        _area("申請コメント", "comment")
    elif mode_key == "route":
        st.write("**🗺️ ルート情報**")
        _fields(("変更前ルート", "route_before"), ("変更前担当者", "op_before_name"))
        _fields(("変更後ルート", "route_after"), ("変更後担当者", "op_after_name"))
        _fields(("次回訪問日", "next_visit"))
        _area("コメント", "comment")
        _fields(("理由", "reason"), ("連絡担当者", "contact_person"))
    elif mode_key == "sroute":
        st.write("**🗺️ ルート情報**")
        _fields(("変更前ルート", "route_before"), ("変更前日付", "date_before"))
        _fields(("変更後ルート", "route_after"), ("変更後日付", "date_after"))
        _area("コメント", "comment")
        _fields(("理由", "reason"), ("連絡担当者", "contact_person"))
    elif mode_key == "dq":
        st.write("**📦 商品**")
        _items(
            dq_extract_items(row),
            [("商品記号", "code"), ("契約数", "count"), ("単価", "price"), ("変更数", "change_qty")],
        )
        _fields(("納品ルート", "route"), ("納品日", "delivery_date"))
        _fields(("理由", "reason"), ("連絡担当者様", "contact_person"))
        _area("特記事項", "comment")
    elif mode_key == "kz":
        st.write("**📦 商品**")
        _items(
            kz_extract_items(row),
            [("商品記号", "code"), ("現在の客中残", "current_balance"), ("変更後の客中残", "new_balance")],
        )
        _fields(("理由", "reason"), ("連絡担当者様", "contact_person"))
        _area("特記事項", "comment")
    elif mode_key == "ps":
        _area("ストップ日", "stop_dates")
        _fields(("次回訪問日", "next_visit_date"))
        _fields(("理由", "reason"), ("連絡担当者様", "contact_person"))
        _area("特記事項", "comment")
    elif mode_key == "cc":
        st.write("**📦 商品**")
        cc_render_items_readonly(cc_extract_items(row), key_prefix=f"{key_prefix}_item")
        st.text_input(
            "増減金額", value=_cc_format_yen(_v("amount_diff")), disabled=True, key=f"{key_prefix}_amount_diff",
        )
        _fields(("理由", "reason"), ("連絡担当者様", "contact_person"))
        _area("特記事項", "comment")
        _fields(("次回訪問日", "next_visit"))
    elif mode_key == "ot":
        _fields(("種別", "category"), ("その他の内容", "category_detail"))
        _area("内容", "content")
        _fields(("連絡担当者様", "contact_person"))
        _area("特記事項", "comment")
    elif mode_key == "cx":
        st.text_input(
            "基礎売上", value=_cc_format_yen(_v("base_sales")) if _v("base_sales") else "",
            disabled=True, key=f"{key_prefix}_base_sales",
        )
        _area("解約理由", "reason")
        _fields(("連絡担当者様", "contact_person"))
        _fields(("回収日", "collection_date"), ("回収ルート", "collection_route"))
        _area("特記事項", "comment")


@st.dialog("📋 差戻しされた申請の内容", width="large")
def show_reject_detail(row, mode_key, mode_label, status_label, reject_date):
    """差戻し理由と申請内容をポップアップで表示する"""
    st.markdown(_READONLY_CSS, unsafe_allow_html=True)
    col = MODE_COLS[mode_key]

    st.write(f"**{mode_label}** ｜ 現在の状況: **{status_label}**")
    # 💡 理由は自由入力のため、記号がMarkdownとして解釈されて表示が崩れないようst.textで出す
    with st.container(border=True):
        st.markdown("**⚠️ 差戻し理由**")
        reason = find_reject_reason(row, mode_key, mode_label.partition(" ")[2])
        if reason:
            st.text(reason)
        elif reason is not None:
            st.caption("差戻し理由は入力されていません。")
        else:
            st.caption("差戻し理由の記録が見つかりませんでした。")
        rejector = _cell(row, col["rejector_name"]) or "（記録なし）"
        st.caption(f"差し戻した人: {rejector}　差戻し日時: {reject_date}")

    st.caption(f"申請日時: {_cell(row, col['timestamp'])}")
    if status_label == "再送":
        st.info("この申請は修正して再申請されています。下は再申請後の内容です。")

    # 💡 内容が変わったときに前回の表示が残らないよう、行の内容のハッシュをkeyに含める
    row_sig = hashlib.md5("|".join(_cell(row, i) for i in range(len(row))).encode("utf-8")).hexdigest()[:8]
    _render_request(row, mode_key, f"rejdet_{mode_key}_{row.name}_{row_sig}")
