# 三國殺 OL 規則核心

四人桌使用無名殺 v1.11.6.2（提交 `abbbd4e7e24b87bc13ef123a9272eefc10017305`）的身分模式、卡牌、武將、AI 和互動元件。執行依賴的授權列在 [THIRD-PARTY.txt](THIRD-PARTY.txt)。對局、技能選擇與資源載入均在本機執行。上游依 GNU GPL 第三版發行，授權全文見 [LICENSE](LICENSE)。[上游發行版及對應原始碼](https://github.com/libnoname/noname/releases/tag/v1.11.6.2)

- `core.zip` 保留使用到的上游 ESM 模組、樣式、隨附執行依賴及 `src/` 原始碼。下載該發行版的 `noname.core.zip`，執行 `python3 vendor/noname/package.py /path/to/noname.core.zip` 即可重建。打包程式會核對發行檔 SHA-256。
- `editions.json` 按官網武將 ID 指定上游武將及每個根技能。衍生、覺醒、裝備和全域技能由核心載入。`skills.json` 是這些實際規則的繁體選將說明。[官方武將庫](https://www.sanguosha.com/hero)
- 唐棠、謀周瑜使用上游提交 `fb3f2011d0631effec3edea26cbd61157ea00ada` 的技能，見 `backport.js`。謀田豐、謝靈毓及部分 OL 版差異由本桌實作。謝靈毓的官網圖鑑保留了未展開的牌名欄位，其【元嫡】起始牌名依發行公告設定。[官方發行公告](https://sanguosha.com/news/20260922_7360_5713)
- 武將圖集和牌圖取自同一上游提交。原遊戲美術歸游卡及相關權利人。`portraits.json` 列出每個版本採用的來源檔，謀田豐使用田豐的立繪。使用 Python、Pillow 及 `python3 vendor/noname/media.py /path/to/cache` 可重建美術資源。[上游素材](https://github.com/libnoname/noname/tree/fb3f2011d0631effec3edea26cbd61157ea00ada/apps/core/image)
