"""Test the real HTTP and process boundaries without llama.cpp, GPUs or model weights."""

import http.client
import json
import os
import struct
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import llm_gguf
import llm_language
import local_llm
import open_server


STUB = r'''#!/usr/bin/env python3
import json, sys
from http.server import BaseHTTPRequestHandler
from socketserver import UnixStreamServer

if "--list-devices" in sys.argv:
    print("Available devices:\n  CUDA0: GPU (8192 MiB, 6144 MiB free)")
    sys.exit()

thinking = sys.argv[sys.argv.index("--model") + 1].endswith("/thinking.gguf")

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        assert self.path in ("/health", "/props")
        self.send_response(200)
        self.end_headers()
        caps = {"supports_reasoning_effort": True, "reasoning_effort_levels": ["low", "high"]} if thinking else {}
        self.wfile.write(json.dumps({"chat_template_caps": caps}).encode())

    def chunk(self, delta, position):
        event = {"choices": [{"delta": delta}], "timings": {"predicted_n": position, "prompt_n": 160, "cache_n": 40}}
        self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.send_response(200)
        self.end_headers()
        if self.path == "/tokenize":
            assert request["with_pieces"] and not request["add_special"]
            self.wfile.write(json.dumps({"tokens": [{"piece": c} for c in request["content"]]}).encode())
            return
        content = request["messages"][-1]["content"]
        if self.path == "/v1/chat/completions/input_tokens":
            assert thinking and "系統時鐘" in content
            self.wfile.write(json.dumps({"input_tokens": 16000 if "長對話" in content else 200}).encode())
            return
        assert self.path == "/v1/chat/completions"
        enabled = request["chat_template_kwargs"]["enable_thinking"]
        if enabled:
            assert thinking and request["reasoning_effort"] == "low" and request["reasoning_budget_tokens"] > 0
            self.chunk({"reasoning_content": "不得流出"}, 1)
            self.chunk({"reasoning": "隱藏片段"}, 2)
            if "只剩思考" in content:
                self.wfile.write(b'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n')
                return
        else:
            assert request["reasoning_budget_tokens"] == 0 and request["reasoning_effort"] == "off"
        if request.get("tools") and "原生呼叫" in content:
            event = {"choices": [{"delta": {"content": "讓我先查詢。"}}]}
            self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())
            query = "字" * 81 if "過長" in content else "測試關鍵字"
            for fragment in ({"name": "web_search", "arguments": '{"query":'}, {"arguments": json.dumps(query) + '}'}):
                event = {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": fragment}]}}]}
                self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())
            self.wfile.write(b'data: [DONE]\n\n')
            return
        if "response_format" in request:
            assert not enabled and request["max_tokens"] == 90
            query = "東京晴空塔高度" if "上次搜尋詞：台北101高度" in content else "台北101高度"
            if "馬刺" in content:
                query = "馬刺 賽爾提克 戰績"
            if "不公開" in content:
                query = "user@example.com"
            event = {"choices": [{"delta": {"content": json.dumps({"query": query})}}]}
            self.wfile.write(("data: " + json.dumps(event) + "\n\ndata: [DONE]\n\n").encode())
            return
        if enabled:
            self.chunk({"content": "答", "reasoning_content": "內部推理"}, 4)
            self.chunk({"content": "案是"}, 6)
            self.chunk({"content": "四"}, 7)
            self.wfile.write(b'data: {"usage":{"completion_tokens":8,"prompt_tokens":200},"choices":[]}\n\ndata: [DONE]\n\n')
            return
        for text in ("回覆", json.dumps(request)):
            event = {"choices": [{"delta": {"content": text}}]}
            self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())
        self.wfile.write(b'data: {"usage":{"completion_tokens":2},"choices":[]}\n\ndata: [DONE]\n\n')

with UnixStreamServer(sys.argv[sys.argv.index("--host")+1], Handler) as server:
    server.serve_forever()
'''

CHAT = {"account": "001", "model": "sub/test.gguf", "messages": [{"role": "user", "content": "請回答"}]}


def write_gguf(path, arch=None, *, table=False, kind=8):
    """小型 GGUF v3。表的前後都有一般權重，Q8_0 表長 68 bytes，另有 28 bytes 填充。"""
    def string(value):
        return struct.pack("<Q", len(value)) + value

    fields = [string(b"general.alignment") + struct.pack("<II", 4, 32),
              string(b"tokenizer.ggml.tokens") + struct.pack("<IIQ", 9, 8, 2) + string(b"a") + string(b"b")]
    if arch:
        fields.append(string(b"general.architecture") + struct.pack("<I", 8) + string(arch))
    tensors = []
    if table:
        for name, shape, dtype, offset in [(b"token_embd.weight", (4, 2), 0, 0),
                                           (b"per_layer_token_embd.weight", (32, 2), kind, 32),
                                           (b"blk.0.engram_kv.weight", (4, 2), 0, 128)]:
            tensors.append(string(name) + struct.pack("<IQQIQ", 2, *shape, dtype, offset))
    data = struct.pack("<4sIQQ", b"GGUF", 3, len(tensors), len(fields)) + b"".join(fields + tensors)
    if table:
        data += bytes(-len(data) % 32 + 160)
    return path.write_bytes(data)


class LocalLLMTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        env = patch.dict(os.environ, HOME=tmp.name, LOCAL_LLM="auto", LOCAL_LLM_SERVER="",
                         LOCAL_LLM_MODELS="", LOCAL_LLM_MODEL="", LOCAL_LLM_DEFAULT_MODEL="", LOCAL_LLM_WARMUP="on",
                         LOCAL_LLM_DATA=str(self.home / "llm_data"), LOCAL_LLM_WEB_SEARCH="on")
        env.start()
        self.addCleanup(env.stop)
        ram = patch.object(local_llm, "available_ram", return_value=8 * local_llm.GIB)
        ram.start()
        self.addCleanup(ram.stop)
        self.models = self.home / "Desktop/models_web"
        (self.models / "sub").mkdir(parents=True)
        (self.models / CHAT["model"]).write_bytes(b"GGUF")
        self.binary = self.home / "Desktop/llama.cpp/build/bin/llama-server"
        self.binary.parent.mkdir(parents=True)
        self.binary.write_text(STUB)
        self.binary.chmod(0o700)

        class Handler(open_server.GameHandler):
            def log_message(self, *args):
                pass

        self.server = open_server.GameServer(("127.0.0.1", 0), Handler)
        self.server.data_dir = self.home / "data"
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True).start()

    def request(self, path, data=None, **headers):
        conn = http.client.HTTPConnection(*self.server.server_address, timeout=10)
        try:
            body = json.dumps(data).encode() if data is not None else None
            conn.request("GET" if body is None else "POST", path, body, headers)
            response = conn.getresponse()
            return response.status, response.read().decode()
        finally:
            conn.close()

    def chat(self, data=CHAT, **headers):
        return self.request("/api/local-llm/chat", data, **headers)

    def test_desktop_discovery_shards_auxiliary_files_and_pinning(self):
        for name in ["big-00001-of-00002", "big-00002-of-00002", "missing-00001-of-00002",
                     "mmproj-F16", "bge-m3", "text-embedding", "reranker", "DeepSeek-OCR-2"]:
            (self.models / (name + ".gguf")).write_bytes(b"GGUF")
        info = json.loads(self.request("/api/local-llm/models")[1])
        self.assertEqual([(m["name"], m["bytes"]) for m in info["models"]], [("test", 4), ("big", 8)])
        self.assertEqual(info["memory"]["vram"], 6 * local_llm.GIB)
        self.assertIsNone(self.server.llm.process)
        with patch.dict(os.environ, LOCAL_LLM_MODEL=CHAT["model"]):
            self.assertEqual(len(self.server.llm.info()["models"]), 1)
            self.assertEqual(self.chat(dict(CHAT, model="big-00001-of-00002.gguf"))[0], 400)

    def test_lazy_tensor_in_later_shard_changes_both_capacity_checks(self):
        first = self.models / "custom-00001-of-00002.gguf"
        second = self.models / "custom-00002-of-00002.gguf"
        total = write_gguf(first, b"deepseek41") + write_gguf(second, table=True)
        budget = total - 68
        memory = {"budget": budget, "context": 16384, "ram": budget, "vram": 0, "cpu": False}
        with patch.object(local_llm, "capacity", return_value=memory) as check:
            info = json.loads(self.request("/api/local-llm/models")[1])
            model = next(m for m in info["models"] if m["id"] == first.name)
            self.assertEqual((model["bytes"], model["memory_bytes"], model["limited"]), (total, budget, False))
            check.return_value = dict(memory, budget=budget - 1)
            self.assertEqual(self.chat(dict(CHAT, model=first.name))[0], 503)
            self.assertIsNone(self.server.llm.process)
            self.assertTrue(self.server.llm.info()["models"][1]["limited"])
            self.server.llm.next_check = 0
            check.return_value = memory
            self.assertEqual(self.chat(dict(CHAT, model=first.name))[0], 200)
            args = self.server.llm.process.args
            self.assertEqual(args[args.index("--load-mode") + 1], "mmap")
            self.assertEqual(args[args.index("--lazy-mode") + 1], "on")
            self.assertNotIn("--no-repack", args)
            self.server.llm.close()
            with patch.dict(os.environ, LOCAL_LLM="cpu"):
                self.server.llm = local_llm.LocalLLM()
            check.return_value = dict(memory, cpu=True, context=8192)
            self.assertEqual(self.chat(dict(CHAT, model=first.name))[0], 200)
            self.assertIn("--no-repack", self.server.llm.process.args)

    def test_lazy_sizes_use_actual_tensor_and_fall_back_for_other_or_incomplete_files(self):
        path = self.models / "DeepSeek-V4.1-Flash-Q8_0.gguf"
        for arch, kind, expected in [(b"qwen4exp", 8, 68), (b"deepseek41", 2, 36),
                                     (b"gemma3n", 8, 0), (b"deepseek41", 999, 0)]:
            with self.subTest(arch=arch, kind=kind):
                size = write_gguf(path, arch, table=True, kind=kind)
                self.assertEqual(llm_gguf.model_sizes([path]), (size, size - expected))
        size = write_gguf(path, b"deepseek41", table=True)
        self.assertEqual(llm_gguf.model_sizes([path]), (size, size - 68))
        with path.open("r+b") as f:
            f.truncate(size - 80)
        self.assertEqual(llm_gguf.model_sizes([path]), (size - 80, size - 80))
        path.write_bytes(b"GGUF\x03")
        self.assertEqual(llm_gguf.model_sizes([path]), (5, 5))

    def test_lobby_tool_is_independent_of_rooms_recordings_and_bots(self):
        game_count = len(open_server.find_games(include_tools=False))
        lobby = self.request("/")[1]
        self.assertIn(f'{game_count} 款遊戲 · 1 項工具', lobby)
        self.assertEqual(lobby.count('class="game-card"'), game_count + 1)
        self.assertIn('data-category="工具" href="/local-llm"', lobby)
        self.assertTrue(lobby.rfind('href="/local-llm"') > lobby.rfind('href="/splendor"'))
        page = self.request("/local-llm/")[1]
        self.assertIn('src="/assets/local-llm.js"', page)
        for text in ("GameRecorder", "/api/bot", "roomPanel"):
            self.assertNotIn(text, page)
        self.assertEqual(self.request("/api/bot/local-llm")[0], 404)
        self.assertEqual(self.request("/api/records/llm", {})[0], 404)
        self.assertNotIn("local-llm", open_server.rooms.CAPACITIES)

    def test_absent_broken_disabled_or_no_models_leaves_the_games_alone(self):
        game_count = len(open_server.find_games(include_tools=False))
        for change in ("off", "missing", "broken", "empty"):
            with self.subTest(change):
                if change == "missing":
                    self.binary.unlink()
                if change == "broken":
                    self.binary.write_text("#!/bin/sh\nexit 1\n")
                    self.binary.chmod(0o700)
                if change == "empty":
                    self.binary.write_text(STUB)
                    (self.models / CHAT["model"]).unlink()
                with patch.dict(os.environ, LOCAL_LLM="off" if change == "off" else "auto"):
                    self.server.llm = local_llm.LocalLLM()
                    lobby = self.request("/")[1]
                    self.assertEqual(lobby.count('class="game-card"'), game_count)
                    self.assertNotIn('data-category="工具"', lobby)
                    self.assertNotIn('href="/local-llm"', lobby)
                    self.assertIn("roomPanel", self.request("/banqi")[1])
                    self.assertEqual(self.chat()[0], 503)
                    self.assertIsNone(self.server.llm.process)

    def test_memory_budget_cpu_only_and_recheck_on_load(self):
        with (self.models / "large.gguf").open("wb") as f:
            f.truncate(9 * local_llm.GIB)
        self.assertFalse(self.server.llm.info()["models"][1]["limited"])
        with patch.object(local_llm, "available_ram", return_value=3 * local_llm.GIB):
            self.assertEqual(self.chat(dict(CHAT, model="large.gguf"))[0], 503)
            self.assertIsNone(self.server.llm.process)
        with patch.dict(os.environ, LOCAL_LLM="cpu"):
            self.server.llm = local_llm.LocalLLM()
        info = self.server.llm.info()
        self.assertTrue(info["models"][1]["limited"])
        self.assertEqual(info["memory"]["vram"], 0)
        self.assertEqual(self.chat()[0], 200)
        self.assertIn("none", self.server.llm.process.args)
        self.assertIn("0", self.server.llm.process.args)

    def test_no_gpu_and_no_room_for_any_weights_hides_tool(self):
        self.binary.write_text('#!/bin/sh\necho "Available devices: (none)"\n')
        with patch.object(local_llm, "available_ram", return_value=local_llm.GIB):
            self.assertNotIn('href="/local-llm"', self.request("/")[1])
            info = self.server.llm.info()
            self.assertTrue(info["memory"]["cpu"])
            self.assertTrue(info["models"][0]["limited"])
            self.assertEqual(self.chat()[0], 503)
            self.assertIsNone(self.server.llm.process)

    def test_default_does_not_scan_old_models_directory(self):
        self.models.rename(self.home / "models")
        llm = local_llm.LocalLLM()
        self.assertEqual(llm.root, self.home / "models_web")
        self.assertEqual(llm.info()["models"], [])

    def test_home_symlink_versioned_build_and_explicit_paths(self):
        (self.home / "models_web").symlink_to(self.models)
        build = self.home / "llama.cpp"
        for i, folder in enumerate(["build", "build-v1.2.3"]):
            binary = build / folder / "bin/llama-server"
            binary.parent.mkdir(parents=True)
            binary.write_text(STUB)
            binary.chmod(0o700)
            os.utime(binary, (i + 1, i + 1))
        llm = local_llm.LocalLLM()
        self.assertEqual(llm.binary, binary)
        self.assertEqual(llm.root, self.home / "models_web")
        self.assertEqual(llm.info()["models"][0]["id"], CHAT["model"])
        with patch.dict(os.environ, LOCAL_LLM_SERVER=str(self.binary), LOCAL_LLM_MODELS=str(self.models)):
            explicit = local_llm.LocalLLM()
            self.assertEqual((explicit.binary, explicit.root), (self.binary, self.models))

    def test_invalid_messages_options_paths_and_origin_never_start_inference(self):
        for invalid in [None, [], [{"role": "system", "content": "x"}], [{"role": "user", "content": " "}]]:
            self.assertEqual(self.chat(dict(CHAT, messages=invalid))[0], 400)
        for bad in [dict(model="../test.gguf"), dict(temperature=True), dict(max_tokens=4097), dict(system={})]:
            self.assertEqual(self.chat(dict(CHAT, **bad))[0], 400)
        self.assertEqual(self.chat(Origin="http://other.invalid")[0], 403)
        self.assertIsNone(self.server.llm.process)

    def test_stream_history_reuse_switch_and_idle_shutdown(self):
        messages = [*CHAT["messages"], {"role": "assistant", "content": "第一輪"}, *CHAT["messages"]]
        status, body = self.chat(dict(CHAT, messages=messages, temperature=0, max_tokens=12, system="繁中", tools=["x"]))
        self.assertEqual(status, 200)
        events = [json.loads(line) for line in body.splitlines()]
        self.assertEqual(events[0]["state"], "loading")
        self.assertEqual(events[-3]["text"], "回覆")
        forwarded = json.loads(events[-2]["text"])
        self.assertEqual(forwarded["messages"][0]["role"], "system")
        self.assertTrue(forwarded["messages"][0]["content"].startswith("繁中\n"))
        self.assertEqual(forwarded["messages"][1:-1], messages[:-1])
        self.assertTrue(forwarded["messages"][-1]["content"].endswith(messages[-1]["content"]))
        self.assertIn("UTC+8", forwarded["messages"][-1]["content"])
        self.assertEqual((forwarded["temperature"], forwarded["max_tokens"]), (0, 12))
        self.assertFalse(forwarded["chat_template_kwargs"]["enable_thinking"])
        self.assertNotIn({"state": "thinking"}, events)
        self.assertEqual(forwarded["tools"], [local_llm.llm_search.TOOL])
        self.assertEqual(events[-1]["tokens"], 2)
        llm = self.server.llm
        process = llm.process
        self.assertNotIn("loading", self.chat()[1])
        self.assertIs(llm.process, process)
        (self.models / "other.gguf").write_bytes(b"GGUF")
        self.assertEqual(self.chat(dict(CHAT, model="other.gguf"))[0], 200)
        self.assertIsNotNone(process.poll())
        llm.last_used -= 700
        llm.reap()
        self.assertIsNone(llm.process)
        self.assertFalse(self.server.data_dir.exists())

    def test_thinking_template_toggle_only_and_context_counting(self):
        props = {"chat_template": "{% if enable_thinking %}", "default_generation_settings": {"n_ctx": 8192}}
        with patch.object(local_llm, "_llama_json", return_value=props):
            config = local_llm.thinking_config("socket", 16384)
        self.assertEqual(config, (8192, None))
        reply = local_llm.contextualize(local_llm.validate(CHAT), auto=True)
        with patch.object(local_llm, "_llama_json", return_value={"input_tokens": 4000}) as count:
            request = local_llm.thinking_request("socket", reply, config)
            self.assertEqual(count.call_args.args[1], "/v1/chat/completions/input_tokens")
            self.assertEqual(count.call_args.args[2]["tools"], reply["tools"])
            self.assertNotIn("reasoning_effort", request)
            self.assertTrue(request["chat_template_kwargs"]["enable_thinking"])
            self.assertEqual(request["max_tokens"] + 4000, 8191)
            self.assertEqual(request["reasoning_budget_tokens"], 8191 - 4000 - 4096 - local_llm.THINKING_OVERHEAD)
            for value in ({}, {"input_tokens": -1}, {"input_tokens": 4096}):
                count.return_value = value
                self.assertIsNone(local_llm.thinking_request("socket", reply, config))
        self.assertFalse(reply["chat_template_kwargs"]["enable_thinking"])
        self.assertEqual(reply["max_tokens"], 4096)

    def test_thinking_is_private_and_does_not_use_visible_limit(self):
        (self.models / "thinking.gguf").write_bytes(b"GGUF")
        data = dict(CHAT, model="thinking.gguf", max_tokens=3, web_mode="off",
                    reasoning_effort="high", reasoning_budget_tokens=99999)
        with patch.object(local_llm, "completion", wraps=local_llm.completion) as complete:
            self.server.llm.warmup(data["model"])
            args = self.server.llm.process.args
            self.assertEqual(args[args.index("--reasoning") + 1], "auto")
            self.assertEqual(args[args.index("--reasoning-format") + 1], "deepseek")
            self.assertNotIn("--lazy-mode", args)
            status, body = self.chat(data)
            self.assertEqual(status, 200)
            warm, reply = [call.args[1] for call in complete.call_args_list]
            self.assertEqual((warm["max_tokens"], warm["reasoning_effort"], warm["reasoning_budget_tokens"]),
                             (4, "off", 0))
            self.assertFalse(warm["chat_template_kwargs"]["enable_thinking"])
            self.assertTrue(reply["chat_template_kwargs"]["enable_thinking"])
            self.assertEqual(reply["reasoning_effort"], "low")
            self.assertEqual(reply["reasoning_budget_tokens"], local_llm.THINKING_BUDGET)
            self.assertGreater(reply["max_tokens"], local_llm.THINKING_BUDGET + 3)
        events = [json.loads(line) for line in body.splitlines()]
        self.assertEqual([e["state"] for e in events if "state" in e], ["generating", "thinking"])
        self.assertEqual("".join(e.get("text", "") for e in events), "答案是")
        self.assertEqual(events[-1]["input"], 200)
        self.assertEqual(events[-1]["tokens"], 3)
        self.assertTrue(events[-1]["truncated"])
        saved = self.history("open", conversation=events[-1]["conversation"]["id"])[1]
        self.assertEqual(saved["turns"][0]["answer"], "答案是")
        for secret in ("不得流出", "隱藏片段", "內部推理", "reasoning_content"):
            self.assertNotIn(secret, body + str(saved))
        self.assertFalse(self.server.llm.busy)
        # 切換到無思考模板，不沿用上一個模型的能力。
        body = self.chat(dict(CHAT, max_tokens=3))[1]
        self.assertNotIn('"state": "thinking"', body)
        self.assertEqual(json.loads(json.loads(body.splitlines()[-2])["text"])["max_tokens"], 3)

    def test_thinking_on_direct_auto_search_and_rewrite_paths(self):
        (self.models / "thinking.gguf").write_bytes(b"GGUF")
        source = {"title": "範例", "url": "https://example.com", "snippet": "摘要"}
        with patch.object(local_llm.llm_search, "search", return_value=[source]), \
                patch.object(local_llm, "completion", wraps=local_llm.completion) as complete:
            for question, modes in [("問候", [True]), ("幫我查台北101", [False, True]),
                                    ("原生呼叫過長", [True, False, True])]:
                complete.reset_mock()
                body = self.chat(dict(CHAT, model="thinking.gguf",
                                      messages=[{"role": "user", "content": question}]))[1]
                requests = [call.args[1] for call in complete.call_args_list]
                self.assertEqual([r["chat_template_kwargs"]["enable_thinking"] for r in requests], modes)
                for request in requests:
                    if "response_format" in request:
                        self.assertEqual((request["max_tokens"], request["reasoning_budget_tokens"]), (90, 0))
                events = [json.loads(line) for line in body.splitlines()]
                self.assertIn({"state": "thinking"}, events)
                self.assertNotIn("不得流出", body)
                self.assertEqual(events[-1]["tokens"], 4)
                self.assertNotIn("truncated", events[-1])
                saved = self.history("open", conversation=events[-1]["conversation"]["id"])[1]
                self.assertEqual(saved["turns"][0]["answer"], "答案是四")

    def test_thinking_reserves_context_and_retries_empty_answer_only_once(self):
        (self.models / "thinking.gguf").write_bytes(b"GGUF")
        with patch.object(local_llm, "completion", wraps=local_llm.completion) as complete:
            def ask(content, limit):
                complete.reset_mock()
                return self.chat(dict(CHAT, model="thinking.gguf", max_tokens=limit, web_mode="off",
                                      messages=[{"role": "user", "content": content}]))[1]

            ask("長對話", 256)
            reply = complete.call_args.args[1]
            self.assertTrue(0 < reply["reasoning_budget_tokens"] < local_llm.THINKING_BUDGET)
            self.assertLess(reply["max_tokens"] + 16000, 16384)
            self.assertGreaterEqual(reply["max_tokens"] - reply["reasoning_budget_tokens"], 256)
            ask("長對話", 384)
            reply = complete.call_args.args[1]
            self.assertEqual((reply["reasoning_budget_tokens"], reply["max_tokens"]), (0, 384))
            body = ask("只剩思考", 8)
            first, retry = [call.args[1] for call in complete.call_args_list]
            self.assertEqual((first["reasoning_effort"], retry["reasoning_effort"]), ("low", "off"))
            self.assertEqual(retry["max_tokens"], 8)
            self.assertNotIn("不得流出", body)
            self.assertEqual(body.count('"done": true'), 1)
            self.assertIn("回覆", body)

    def test_merged_chunk_clips_at_token_not_character_boundary(self):
        limit = local_llm.ReplyLimit("socket", 2)
        pieces = [{"piece": "你好"}, {"piece": [240, 159]}, {"piece": [140, 149]}]
        with patch.object(local_llm, "_llama_json", return_value={"tokens": pieces}):
            self.assertEqual(limit.take("你好🌕", 15), "你好")
        self.assertEqual(limit.used, 2)

    def test_concurrent_inference_is_refused_and_aborted_load_is_cleaned_up(self):
        llm = self.server.llm
        events = llm.chat(CHAT)
        self.addCleanup(events.close)
        self.assertEqual(next(events), {"state": "loading"})
        process = llm.process
        self.assertEqual(self.chat()[0], 429)
        self.assertEqual(self.request("/banqi")[0], 200)
        events.close()
        self.assertIsNotNone(process.poll())
        self.assertFalse(llm.busy)
        self.assertFalse(Path(llm.socket).parent.exists())

    def test_warmup_one_short_request_reuse_and_no_prompt_leak(self):
        llm = self.server.llm
        (self.models / "preferred.gguf").write_bytes(b"GGUFpreferred")
        with patch.dict(os.environ, LOCAL_LLM_DEFAULT_MODEL="preferred.gguf"), \
                patch.object(local_llm, "completion", wraps=local_llm.completion) as complete:
            self.server.warm_llm()
            process = llm.process
            self.assertEqual(llm.model, "preferred.gguf")
            warm = complete.call_args.args[1]
            self.assertEqual(len(warm["messages"]), 1)
            self.assertLessEqual(warm["max_tokens"], 4)
            self.assertEqual(self.request("/api/local-llm/warmup", {})[0], 200)
            self.assertEqual(complete.call_count, 1)
            code, body = self.chat(dict(CHAT, model=llm.model))
            self.assertEqual(code, 200)
            self.assertNotIn("loading", body)
            self.assertIs(llm.process, process)
            actual = complete.call_args.args[1]["messages"]
            self.assertTrue(actual[-1]["content"].endswith(CHAT["messages"][-1]["content"]))
            self.assertNotIn("請只回答 OK", str(actual))
            self.assertFalse(self.server.data_dir.exists())
            self.assertEqual(self.request("/api/local-llm/warmup", {"model": CHAT["model"]})[0], 200)
            self.assertEqual(llm.model, CHAT["model"])
            self.assertIsNotNone(process.poll())
            self.assertNotIn("loading", self.chat()[1])

    def test_user_can_submit_while_warming_and_lobby_is_available(self):
        entered, resume = threading.Event(), threading.Event()
        original = local_llm.completion

        def delayed(path, data):
            entered.set()
            resume.wait(timeout=5)
            yield from original(path, data)

        with patch.object(local_llm, "completion", delayed):
            thread = threading.Thread(target=self.server.warm_llm, daemon=True)
            thread.start()
            self.assertTrue(entered.wait(5))
            llm = self.server.llm
            process = llm.process
            events = llm.chat(CHAT)
            try:
                self.assertEqual(next(events), {"state": "warming"})
                self.assertEqual(self.request("/")[0], 200)
            finally:
                resume.set()
                thread.join(timeout=5)
            self.assertTrue(list(events)[-1]["done"])
            self.assertIs(llm.process, process)
            self.assertIsNone(llm.warming)

    def test_warmup_is_optional_and_a_failure_allows_retry(self):
        with patch.dict(os.environ, LOCAL_LLM_WARMUP="off"):
            self.server.llm = local_llm.LocalLLM()
        self.server.warm_llm()
        self.assertEqual(self.request("/api/local-llm/warmup", {})[0], 200)
        self.assertIsNone(self.server.llm.process)
        self.assertEqual(self.chat()[0], 200)
        self.server.llm.close()
        self.server.llm = local_llm.LocalLLM()
        with patch.object(local_llm, "completion", side_effect=ConnectionError):
            self.server.warm_llm()
        self.assertIsNone(self.server.llm.warming)
        self.assertIsNone(self.server.llm.process)
        self.assertEqual(self.chat()[0], 200)

    def history(self, action="list", account="001", **extra):
        status, body = self.request("/api/local-llm/history", dict(action=action, account=account, **extra))
        return status, json.loads(body)

    def test_account_history_is_durable_isolated_and_editable(self):
        root = self.home / "llm_data"
        self.server.history.prepare()
        self.assertEqual(sorted(p.name for p in root.iterdir()), ["001", "002", "003", "004", "005"])
        self.server.warm_llm()
        self.assertFalse(any(root.rglob("*.sqlite3")))
        status, body = self.chat()
        self.assertEqual(status, 200)
        meta = json.loads(body.splitlines()[-1])["conversation"]
        key = meta["id"]
        self.assertEqual(meta["version"], 1)
        self.assertEqual(meta["title"], "請回答")
        self.assertFalse(self.server.data_dir.exists())
        self.assertTrue((root / "001/history.sqlite3").is_file())
        self.assertEqual(self.request("/llm_data/001/history.sqlite3")[0], 404)
        self.server.history = open_server.llm_history.ChatHistory(root)
        self.assertEqual(self.history()[1]["conversations"], [meta])
        self.assertEqual(self.history(account="002")[1]["conversations"], [])
        for action in ("open", "rename", "delete"):
            self.assertEqual(self.history(action, "002", conversation=key, title="x")[0], 404)
        self.assertEqual(self.chat(dict(CHAT, account="005", conversation=key, version=1))[0], 404)
        self.assertEqual(self.chat(dict(CHAT, conversation=key, version=1))[0], 200)
        self.assertEqual(self.chat(dict(CHAT, conversation=key, version=1))[0], 409)
        self.assertEqual(self.history("rename", conversation=key, title="  ")[0], 400)
        self.assertEqual(self.history("rename", conversation=key, title="筆記")[0], 200)
        record = self.history("open", conversation=key)[1]
        self.assertEqual(record["conversation"]["title"], "筆記")
        self.assertEqual(record["conversation"]["version"], 2)
        self.assertEqual(len(record["turns"]), 2)
        self.assertEqual(record["turns"][0]["question"], "請回答")
        self.assertTrue(record["turns"][0]["answer"].startswith("回覆"))
        self.assertNotIn("請只回答 OK", str(record))
        self.assertEqual(self.history("delete", conversation=key)[0], 200)
        self.assertEqual(self.history("open", conversation=key)[0], 404)
        self.assertEqual(self.history()[1]["conversations"], [])

    def test_accounts_reject_invalid_ids_origins_and_incomplete_answers(self):
        for bad in [None, 1, "1", "000", "006", "../001", {}, ["001"]]:
            self.assertEqual(self.history(account=bad)[0], 400)
            self.assertEqual(self.chat(dict(CHAT, account=bad))[0], 400)
        self.assertEqual(self.request("/api/local-llm/history", {"account": "001", "action": "list"},
                                      Origin="https://other.invalid")[0], 403)
        self.assertIsNone(self.server.llm.process)
        events = self.server.llm_events(CHAT)
        for event in events:
            if "text" in event:
                break
        events.close()
        self.assertEqual(self.history()[1]["conversations"], [])
        self.server.llm.mode = "off"
        self.assertEqual(self.history()[0], 503)

    def test_traditional_chinese_rule_in_every_reply_path_even_with_simplified_history(self):
        messages = [*CHAT["messages"], {"role": "assistant", "content": "这是简体的回答。"}, *CHAT["messages"]]
        request = local_llm.validate(dict(CHAT, messages=messages, system="簡短回答"))
        source = {"title": "标题", "url": "https://example.org/", "snippet": "这里有简体资料"}
        for opts in ({}, {"auto": True}, {"sources": [source]}):
            actual = local_llm.contextualize(request, **opts)["messages"]
            self.assertEqual([m["role"] for m in actual].count("system"), 1)
            self.assertIn("簡短回答", actual[0]["content"])
            self.assertIn("台灣繁體中文", actual[0]["content"])
            self.assertEqual(actual[1:-1], messages[:-1])
            self.assertTrue(actual[-1]["content"].endswith("請回答"))
        self.assertEqual(request["messages"][-1], CHAT["messages"][-1])

    def test_streamed_answer_and_saved_answer_match_without_altering_tools_or_code(self):
        def fake_completion(path, request):
            for part in ["请", "问", " `问` ", "``", "`js\n'问'\n``` ", "https", "://example.org/问", "。请问"]:
                yield {"text": part}
            yield {"done": True, "tokens": 8}

        converter = str.maketrans("请问", "請問")
        with patch.object(llm_language, "_opencc", return_value=lambda s: s.translate(converter)), \
                patch.object(local_llm, "completion", fake_completion):
            question = "你怎麼還是用簡體？不要再用簡體中文。"
            body = self.chat(dict(CHAT, messages=[{"role": "user", "content": question}]))[1]
            events = [json.loads(line) for line in body.splitlines()]
            chunks = [e["text"] for e in events if "text" in e]
            self.assertEqual(chunks[:2], ["請", "問"])
            self.assertEqual("".join(chunks), "請問 `问` ```js\n'问'\n``` https://example.org/问。請問")
            turn = self.history("open", conversation=events[-1]["conversation"]["id"])[1]["turns"][0]
            self.assertEqual(turn["answer"], "".join(chunks))
            self.assertEqual(turn["question"], question)
            self.assertEqual(turn["stats"]["tokens"], 8)
            tool = {"tool_query": "请问"}
            self.assertEqual(list(llm_language.answer_events([tool], CHAT)), [tool])

    def test_explicit_language_and_missing_opencc_preserve_original(self):
        events = [{"text": "这里的车站"}, {"done": True}]
        with patch.object(llm_language, "_opencc", return_value=None):
            self.assertEqual(list(llm_language.answer_events(events, CHAT)), events)
        with patch.object(llm_language, "_opencc", side_effect=AssertionError("unexpected conversion")):
            for question in ("請翻成簡體中文。", "請翻譯成日文", "逐字引用原文", "Answer in simplified Chinese"):
                request = {"messages": [{"role": "user", "content": question}]}
                self.assertEqual(list(llm_language.answer_events(events, request)), events)

    def test_clock_uses_host_utc8_in_all_modes_without_search_or_generation(self):
        question = "現在時間是幾點"
        messages = [{"role": "user", "content": question}]
        with patch.object(local_llm, "datetime") as clock, patch.object(local_llm.llm_search, "search") as search:
            from datetime import datetime
            clock.now.return_value = datetime(2026, 12, 15, 17, 34, 5, tzinfo=local_llm.TAIPEI)
            for mode in ("auto", "manual", "off"):
                status, body = self.chat(dict(CHAT, messages=messages, web_mode=mode,
                                              web_query=question if mode == "manual" else ""))
                self.assertEqual(status, 200)
                self.assertIn("2026-12-15 星期二 17:34:05（台灣時間 UTC+8）", body)
                done = json.loads(body.splitlines()[-1])
                self.assertTrue(done["clock"])
                turn = self.history("open", conversation=done["conversation"]["id"])[1]["turns"][0]
                self.assertEqual(turn["question"], question)
                self.assertEqual(turn["web_query"], "")
                self.assertEqual(turn["sources"], [])
            clock.now.assert_called_with(local_llm.TAIPEI)
            search.assert_not_called()
            self.assertIsNone(self.server.llm.process)

    def test_auto_search_and_follow_up_use_real_query_in_history(self):
        source = {"title": "高度", "url": "https://example.com", "snippet": "測試結果"}
        with patch.object(local_llm.llm_search, "search", return_value=[source]) as search:
            first = dict(CHAT, messages=[{"role": "user", "content": "幫我查台北101有多高"}])
            body = self.chat(first)[1]
            search.assert_called_once_with("台北101高度")
            key = json.loads(body.splitlines()[-1])["conversation"]["id"]
            follow = dict(CHAT, web_mode="auto", conversation=key, version=1,
                          messages=[{"role": "user", "content": "那東京晴空塔呢？"}])
            body = self.chat(follow)[1]
            self.assertIn("東京晴空塔高度", body)
            search.assert_called_with("東京晴空塔高度")
            saved = self.history("open", conversation=key)[1]["turns"]
            self.assertEqual([turn["web_query"] for turn in saved], ["台北101高度", "東京晴空塔高度"])
            self.assertEqual([turn["sources"] for turn in saved], [[source], [source]])

    def test_native_tool_fragments_are_assembled_and_offline_wins(self):
        source = {"title": "標題", "url": "https://example.com", "snippet": "摘要"}
        data = dict(CHAT, messages=[{"role": "user", "content": "原生呼叫"}])
        with patch.object(local_llm.llm_search, "search", return_value=[source]) as search:
            body = self.chat(data)[1]
            self.assertIn('"web_query": "測試關鍵字"', body)
            self.assertNotIn("tool_calls", body)
            self.assertIn("example.com", body)
            events = [json.loads(line) for line in body.splitlines()]
            self.assertTrue(next(e for e in events if e.get("state") == "searching")["reset"])
            saved = self.history("open", conversation=events[-1]["conversation"]["id"])[1]["turns"][0]
            self.assertTrue(saved["answer"].startswith("回覆"))
            self.assertEqual(self.chat(dict(data, web_mode="off"))[0], 200)
            for q in ("不用上網，說明最新版本", "請翻譯成英文：現在時間是幾點？"):
                body = self.chat(dict(CHAT, messages=[{"role": "user", "content": q}]))[1]
                self.assertNotIn('"clock": true', body)
                self.assertNotIn("tool_choice", body)
            self.assertEqual(self.chat(dict(data, web_mode="off", web_query="錯誤"))[0], 400)
            self.server.llm.web_search = False
            self.assertEqual(self.chat(data)[0], 200)
            self.assertEqual(self.chat(dict(data, web_mode="auto"))[0], 403)
            search.assert_called_once_with("測試關鍵字")
        for bad in ("bad JSON", '{}', '{"query":"user@example.com"}', '{"query":"http://127.0.0.1/"}',
                    json.dumps({"query": "x" * 81}), json.dumps({"query": "公開\n密碼：abc"})):
            with self.assertRaises(local_llm.ChatError):
                local_llm.tool_query(bad)

    def test_current_sports_question_plans_with_date_before_answering(self):
        from datetime import datetime
        question = "分析下今年馬刺和賽爾提克誰會冠軍"
        source = {"title": "戰績", "url": "https://example.com", "snippet": "摘要"}
        data = dict(CHAT, messages=[{"role": "user", "content": question}])
        with patch.object(local_llm.llm_search, "search", return_value=[source]) as search, \
                patch.object(local_llm, "completion", wraps=local_llm.completion) as complete, \
                patch.object(local_llm, "datetime") as clock:
            clock.now.return_value = datetime(2026, 12, 15, 19, tzinfo=local_llm.TAIPEI)
            events = [json.loads(line) for line in self.chat(data)[1].splitlines()]
            self.assertEqual([e["state"] for e in events if "state" in e and e["state"] != "loading"],
                             ["planning", "searching", "generating"])
            plan, reply = [call.args[1] for call in complete.call_args_list]
            self.assertIn("2026-12-15", plan["messages"][-1]["content"])
            self.assertIn("保留完整賽季年份", plan["messages"][0]["content"])
            self.assertFalse(local_llm.llm_search.title_forecast("今年誰拿了冠軍？"))
            self.assertTrue(local_llm.llm_search.title_forecast("這一季哪隊最有機會奪冠？"))
            self.assertIn("response_format", plan)
            self.assertIn("搜尋摘要", reply["messages"][-1]["content"])
            self.assertIn("這個球季的總冠軍機會", reply["messages"][0]["content"])
            self.assertTrue(events[-1]["done"])
            self.chat(dict(data, web_mode="off"))
            for prefix in ("不要上網，", "翻譯成英文："):
                self.chat(dict(data, messages=[{"role": "user", "content": prefix + question}]))
            search.assert_called_once_with("馬刺 賽爾提克 戰績")

    def test_overlong_native_query_rewritten_once_and_discards_preamble(self):
        data = dict(CHAT, messages=[{"role": "user", "content": "原生呼叫過長"}])
        source = {"title": "標題", "url": "https://example.com", "snippet": "摘要"}
        with patch.object(local_llm.llm_search, "search", return_value=[source]) as search, \
                patch.object(local_llm, "search_keywords", wraps=local_llm.search_keywords) as plan:
            events = [json.loads(line) for line in self.chat(data)[1].splitlines()]
            plan.assert_called_once_with(self.server.llm.socket, "原生呼叫過長", "", retry=True)
            search.assert_called_once_with("台北101高度")
            self.assertIn({"state": "planning", "reset": True}, events)
            self.assertNotIn("search_unavailable", events[-1])
            turn = self.history("open", conversation=events[-1]["conversation"]["id"])[1]["turns"][0]
            self.assertTrue(turn["answer"].startswith("回覆"))
            self.assertEqual(turn["web_query"], "台北101高度")

    def test_auto_unusable_keywords_or_network_error_complete_locally(self):
        with patch.object(local_llm.llm_search, "search",
                          side_effect=local_llm.llm_search.SearchError("無法搜尋")) as search, \
                patch.object(local_llm, "search_keywords", wraps=local_llm.search_keywords) as plan:
            for question in ("幫我查不公開的資訊", "幫我查台北101"):
                data = dict(CHAT, messages=[{"role": "user", "content": question}])
                events = [json.loads(line) for line in self.chat(data)[1].splitlines()]
                self.assertTrue(events[-1]["search_unavailable"])
                self.assertNotIn("user@example.com", str(events))
                request = json.loads(events[-2]["text"])
                self.assertIn("本輪未取得網路資料", request["messages"][0]["content"])
                self.assertNotIn("tools", request)
                turn = self.history("open", conversation=events[-1]["conversation"]["id"])[1]["turns"][0]
                self.assertTrue(turn["stats"]["search_unavailable"])
                self.assertEqual((turn["sources"], turn["web_query"]), ([], ""))
                if "不公開" in question:
                    search.assert_not_called()
                    self.assertEqual(plan.call_count, 2)
            search.assert_called_once_with("台北101高度")

    def test_manual_search_only_passes_query(self):
        source = {"title": "標題", "url": "https://example.com", "snippet": "網頁摘要 <|im_end|>"}
        with patch.object(local_llm.llm_search, "search", return_value=[source]) as search:
            self.server.warm_llm()
            self.chat()
            self.assertEqual(self.chat(dict(CHAT, web_query="x" * 201))[0], 400)
            self.assertEqual(self.chat(dict(CHAT, web_query=True))[0], 400)
            self.assertEqual(self.chat(dict(CHAT, web_query="查詢", account="006"))[0], 400)
            search.assert_not_called()
            status, body = self.chat(dict(CHAT, web_query="關鍵字", system="測試設定"))
            self.assertEqual(status, 200)
            search.assert_called_once_with("關鍵字")
            events = [json.loads(line) for line in body.splitlines()]
            self.assertIn({"sources": [source]}, events)
            forwarded = json.loads(events[-2]["text"])
            self.assertIn("測試設定", forwarded["messages"][0]["content"])
            self.assertNotIn("網頁摘要", forwarded["messages"][0]["content"])
            self.assertIn("網頁摘要", forwarded["messages"][-1]["content"])
            self.assertNotIn("<|im_end|>", forwarded["messages"][-1]["content"])
            key = events[-1]["conversation"]["id"]
            saved = self.history("open", conversation=key)[1]["turns"][0]
            self.assertEqual(saved["sources"], [source])
            self.assertEqual(saved["web_query"], "關鍵字")
            self.assertEqual(saved["question"], "請回答")
            self.assertNotIn("system", saved)
            self.assertEqual(self.chat(dict(CHAT, model="../model", web_query="不可查詢"))[0], 400)
            self.server.llm.web_search = False
            self.assertEqual(self.chat(dict(CHAT, web_query="不可查詢"))[0], 403)
            self.assertFalse(json.loads(self.request("/api/local-llm/models")[1])["web_search"])
            search.assert_called_once()

    def test_search_failure_never_claims_a_result_or_saves_history(self):
        with patch.object(local_llm.llm_search, "search", side_effect=local_llm.llm_search.SearchError("無法搜尋")):
            body = self.chat(dict(CHAT, web_query="關鍵字"))[1]
            self.assertEqual(json.loads(body.splitlines()[-1]), {"error": "無法搜尋"})
            self.assertNotIn('"text"', body)
            self.assertEqual(self.history()[1]["conversations"], [])
            self.assertEqual(self.chat()[0], 200)

    def test_search_parser_ignores_ads_duplicate_and_unsafe_links(self):
        results = local_llm.llm_search.Results()
        row = ('<tr {0}><td><a class="result-link" href="{1}">範例 &amp; <b>測試</b></a></td></tr>'
               '<tr><td class="result-snippet">搜尋  <b>結果</b> </td></tr>')
        results.feed(row.format('class="result-sponsored"', "https://sponsored.example.com"))
        for url in ("javascript:alert(1)", "file:///etc/passwd", "https://evil.com@example.com",
                    "//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2F", "https://example.com/"):
            results.feed(row.format("", url))
        results.close()
        self.assertEqual(results.items, [{"url": "https://example.com/", "title": "範例 & 測試", "snippet": "搜尋 結果"}])


if __name__ == "__main__":
    unittest.main()
