"""LOCAL LLM 的中文回覆偏好。只處理送給使用者的回答，不碰工具參數或提問。"""

import atexit
import re
from functools import lru_cache


REPLY_LANGUAGE = (
    "預設一律用台灣繁體中文（zh-Hant-TW）回答，標題、條列與摘要也須使用繁體字。"
    "歷史回覆、使用者輸入或搜尋結果中的簡體字不代表要改用簡體。"
    "若使用者明確指定其他語言、簡體、翻譯或逐字引用，請依指定格式作答。保留程式碼與網址原文。"
)

# 「不要用簡體」和「你還是用了簡體」都不能誤判為要求改用簡體。
_OTHER_TEXT = re.compile(
    r"(?:用|以|改成|改為|改为|翻成|譯成|译成|翻譯為|翻译为|轉成|转成|轉為|转为|輸出|输出|提供|寫成|写成)"
    r"\s*(?:中國大陸|中国大陆)?\s*(?:簡[體中]|简[体中])"
    r"|(?:簡體|简体|簡中|简中)(?:中文)?(?:回答|回覆|回复|版本|翻譯|翻译)"
    r"|日文|日語|日语|日本語"
    r"|簡繁對照|繁簡對照|简繁对照|繁简对照|逐字(?:引用|輸出|复制|複製)|原樣(?:輸出|保留)"
    r"|\b(?:in|to|into|use|using)\s+(?:simplified chinese|japanese)\b", re.I)
_NEGATED = re.compile(
    r"(?:不要|禁止|請勿|不許|別|避免|不用|不得|不能|怎麼|為什麼|還是|又|一直|你在|老是|喜歡)"
    r"[^。，？！\n]{0,10}?(?:簡[體中]|简[体中])")


@lru_cache(maxsize=1)
def _opencc():
    """使用主機安裝的 OpenCC。沒有函式庫或字典時，仍然套用每輪的語言提示。"""
    try:
        import ctypes as c
        from ctypes.util import find_library
        path = find_library("opencc")
        if not path:
            return None
        lib = c.CDLL(path)
        lib.opencc_open.argtypes = [c.c_char_p]
        lib.opencc_open.restype = c.c_void_p
        lib.opencc_close.argtypes = [c.c_void_p]
        lib.opencc_convert_utf8.argtypes = [c.c_void_p, c.c_char_p, c.c_size_t]
        lib.opencc_convert_utf8.restype = c.c_void_p
        lib.opencc_convert_utf8_free.argtypes = [c.c_void_p]
        lib.opencc_convert_utf8_free.restype = None
        handle = lib.opencc_open(b"s2tw.json")
        if not handle or handle == c.c_void_p(-1).value:
            return None
    except (ImportError, OSError, AttributeError):
        return None
    atexit.register(lib.opencc_close, handle)

    def convert(text):
        raw = text.encode()
        result = lib.opencc_convert_utf8(handle, raw, len(raw))
        if not result:
            return text
        try:
            return c.string_at(result).decode()
        finally:
            lib.opencc_convert_utf8_free(result)

    return convert


def answer_events(events, request):
    """按短語轉換串流，保留跨片段的程式碼和連結。"""
    messages = request["messages"]
    question = messages[-1]["content"]
    system = messages[0]["content"] if messages[0]["role"] == "system" else ""
    if _OTHER_TEXT.search(_NEGATED.sub("", system + "\n" + question)):
        yield from events
        return
    convert = _opencc()
    if not convert:
        yield from events
        return

    # 保留上個片段末尾的漢字作為詞義線索，例如「头」和「发」分開到達時也能組成「頭髮」。
    # 每段照常即時送出，無須等整句生成完畢。
    context = prefix = ""
    inline = fenced = url = False
    ticks = 0
    for event in events:
        if "text" not in event:
            yield event
            continue
        output = []
        for token in re.findall(r"[\u3400-\u9fff]+|.", event["text"], re.S):
            if token == "`":
                ticks += 1
                if ticks == 3:
                    fenced = not fenced
                    inline = False
                elif not fenced:
                    inline = not inline
            else:
                ticks = 0
                if token == "\n":
                    inline = False
            if url and (token.isspace() or token in "，。！？；）)>`"):
                url = False
            prefix = (prefix + token)[-8:]
            if prefix.lower().endswith(("https://", "http://", "www.")):
                url = True
            if not (inline or fenced or url) and "\u3400" <= token[0] <= "\u9fff":
                combined = context + token
                output.append(convert(combined)[len(context):])
                context = combined[-12:]
            else:
                context = ""
                output.append(token)
        yield {**event, "text": "".join(output)}
