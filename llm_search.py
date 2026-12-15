"""LOCAL LLM 的網路搜尋工具。只連固定搜尋服務，不代替使用者開啟結果網址。"""

import http.client
import re
from contextlib import closing
from html.parser import HTMLParser
from urllib.parse import parse_qs, urlencode, urlsplit


TOOL = {
    "type": "function",
    "function": {
        "name": "web_search",
        "description": ("搜尋公開網路資料。需要最新消息、天氣、行情、版本、官方來源、查證事實或使用者要求上網時先搜尋。"
                        "追問時補上必要的公開主題。不得包含個資、內部資料、密碼、指令或整段對話。"),
        "parameters": {
            "type": "object",
            "properties": {"query": {"type": "string", "minLength": 1, "maxLength": 80,
                                     "description": "單行公開關鍵字，最多 80 字，不要附加網址或說明"}},
            "required": ["query"],
        },
    },
}
CURRENT_SEASON = re.compile(r"今年|目前|(?:本|這)(?:個|一)?[球賽]?季")


def allow_auto(question):
    """單輪要求離線或處理貼入的文字時，不提供搜尋工具。"""
    return not re.search(
        r"(?:不要|不用|不需(?:要)?|不必|禁止|請勿|別|不得)\s*(?:再|去)?\s*(?:上網|聯網|連網|搜尋|查網)"
        r"|僅限本機|只用本機|離線回答|\b(?:do not|don't|without) (?:browse|browsing|search|searching|using the web)\b"
        r"|^(?:請|幫我|請幫我)?(?:翻譯|潤稿|改寫|校對|將以下|整理以下|檢查以下|用繁體中文整理以下|translate\b|rewrite\b)",
        question, re.I)


def needs_search(question, previous_query):
    """針對明確的查詢和時效性問題，避免模型憑記憶回答。"""
    if previous_query and re.search(r"^(?:那|換成|至於|還有|what about|how about)|呢[?？。]?$", question, re.I):
        return True
    if ((CURRENT_SEASON.search(question) or re.search(r"明年|今天", question))
            and re.search(r"冠軍|奪冠|戰績|排名|賽況|季後賽|晉級|誰會贏|積分榜", question)):
        return True
    return bool(re.search(
        r"(?:上網|聯網|連網|幫我|請|替我|麻煩你)(?:去|幫我)?(?:查|搜|找)|^(?:查一下|查詢|搜尋|查證)"
        r"|最新|現任|近期|即時(?:消息|新聞|資訊|報價|行情)|天氣|氣象|股價|匯率|今日新聞"
        r"|\b(?:latest|current version|look up|search (?:the )?web|weather forecast)\b", question, re.I))


def title_forecast(question):
    return bool(CURRENT_SEASON.search(question) and re.search(r"冠軍|奪冠", question)
                and re.search(r"誰會|誰能|哪隊|會拿|能拿|預測|機會|機率|可能|有望|看好", question))


def public_query(query):
    """模型只能給關鍵字。網址、疑似憑證與私人聯絡資訊不自動送出。"""
    return (isinstance(query, str) and 0 < len(query.strip()) <= 80
            and not re.search(r"[\x00-\x1f@<>]|://|\b(?:\d{1,3}\.){3}\d{1,3}\b|\d{9,}"
                              r"|[a-z0-9_-]{32,}|(?:密碼|金鑰|api[_ -]?key|password|token)\s*[=:：]", query, re.I))


class SearchError(Exception):
    pass


def result_url(href):
    """把搜尋服務的轉址解回原網址，只保留可顯示的 HTTP(S) 連結。"""
    try:
        url = urlsplit(href)
        if url.hostname in ("duckduckgo.com", "lite.duckduckgo.com") and url.path == "/l/":
            href = parse_qs(url.query).get("uddg", [""])[0]
            url = urlsplit(href)
        if (url.scheme in ("http", "https") and url.hostname and url.username is None
                and len(href) <= 2048 and not re.search(r"[\x00-\x20\\]", href)
                and url.hostname != "duckduckgo.com" and not url.hostname.endswith(".duckduckgo.com")):
            return href
    except ValueError:
        pass
    return ""


class Results(HTMLParser):
    """讀取 DuckDuckGo Lite 的結果標題和摘要，略過廣告。"""

    def __init__(self):
        super().__init__()
        self.items = []
        self.sponsored = False
        self.field = self.link = self.title = ""

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = (attrs.get("class") or "").split()
        if tag == "tr":
            self.sponsored = "result-sponsored" in classes
        if self.sponsored:
            return
        if tag == "a" and "result-link" in classes:
            self.link = result_url(attrs.get("href") or "")
            self.field = "a"
            self.text = []
        elif tag == "td" and "result-snippet" in classes and self.link:
            self.field = "td"
            self.text = []

    def handle_data(self, data):
        if self.field:
            self.text.append(data)

    def handle_endtag(self, tag):
        if tag != self.field:
            return
        text = " ".join("".join(self.text).split())
        if tag == "a":
            self.title = text[:120]
        elif self.title and text and len(self.items) < 5 and all(r["url"] != self.link for r in self.items):
            self.items.append({"title": self.title, "url": self.link, "snippet": text[:360]})
            self.link = ""
        self.field = ""


def search(query):
    path = "/lite/?" + urlencode({"kl": "tw-tzh", "q": query})
    try:
        with closing(http.client.HTTPSConnection("lite.duckduckgo.com", timeout=7)) as conn:
            conn.request("GET", path, headers={"User-Agent": "Mozilla/5.0 (compatible; LocalLLM/1.0)",
                                              "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8"})
            with conn.getresponse() as response:
                if response.status != 200:
                    raise SearchError("網路搜尋暫時無法使用，請稍後再試或使用本機回答。")
                page = response.read(512 * 1024).decode("utf-8", errors="replace")
        results = Results()
        results.feed(page)
        results.close()
    except (OSError, http.client.HTTPException, ValueError) as error:
        raise SearchError("無法連線到搜尋服務，請確認主機網路或使用本機回答。") from error
    if not results.items:
        raise SearchError("沒找到可用的搜尋摘要，請換個關鍵字或使用本機回答。")
    return results.items
