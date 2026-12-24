// ==UserScript==
// @name スターバックス オンラインストア 最速検知＆自動カート投入
// @namespace https://www.starbucks.co.jp/onlinestore/
// @version 1.1.4
// @description 開閉式・ドラッグ移動式横長パネル（キーワード／商品コード欄2つ〜・各欄数量1〜10）。商品ページ・検索結果を取得して在庫を検知し、カート投入してカート画面へ移行します。支払いは手動です（自動支払いはしません）。仮想待合室の回避はしません。
// @author Muse
// @updateURL https://raw.githubusercontent.com/omotimotimotidayo/starbucks-fast-buy/main/starbucks-fast-buy.meta.js
// @downloadURL https://raw.githubusercontent.com/omotimotimotidayo/starbucks-fast-buy/main/starbucks-fast-buy.user.js
// @match https://*.starbucks.co.jp/*
// @grant GM_getValue
// @grant GM_setValue
// @grant GM_xmlhttpRequest
// @grant unsafeWindow
// @connect menu.starbucks.co.jp
// @connect product.starbucks.co.jp
// @connect cart.starbucks.co.jp
// @connect www.starbucks.co.jp
// @run-at document-start
// @noframes
// ==/UserScript==
