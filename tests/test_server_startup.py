"""遊戲伺服器啟動失敗時仍應顯示這次的錯誤。"""
import errno
import io
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import open_server


class ServerStartupTest(unittest.TestCase):
    def test_failed_bind_closes_socket_and_preserves_error(self):
        for code in (errno.EADDRINUSE, errno.EADDRNOTAVAIL):
            with self.subTest(code=code), patch("socket.socket") as socket:
                error = OSError(code, "bind failed")
                socket.return_value.bind.side_effect = error
                with self.assertRaises(OSError) as raised:
                    open_server.GameServer(("127.0.0.1", 8686), open_server.GameHandler)
                self.assertIs(raised.exception, error)
                socket.return_value.close.assert_called_once_with()

    def test_background_failure_excludes_previous_traceback(self):
        def failed_start(command, stdout, **kwargs):
            stdout.write("port 8686 已被占用。\n".encode())
            return Mock(**{"poll.return_value": 1})

        output = io.StringIO()
        with tempfile.TemporaryDirectory() as folder:
            log = Path(folder) / "server.log"
            log.write_text("上次的錯誤\nAttributeError: rooms\n")
            with patch.multiple(open_server, LOG_FILE=log, PID_FILE=Path(folder) / "server.pid"), \
                    patch("subprocess.Popen", failed_start), redirect_stdout(output):
                self.assertEqual(open_server.start("127.0.0.1", 8686), 1)
            self.assertIn("port 8686 已被占用", output.getvalue())
            self.assertNotIn("AttributeError", output.getvalue())
            self.assertIn("AttributeError", log.read_text())


if __name__ == "__main__":
    unittest.main()
