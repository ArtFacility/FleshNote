"""Suite-wide guard preventing backend tests from hitting live TSA or host config."""

import atexit
import os
import shutil
import sys
import tempfile
import unittest
import unittest.mock as mock
import urllib.request


def install_tsa_test_guard():
    """Enable live-TSA network blocking and isolate TSA device_token config dir."""
    os.environ.setdefault("FLESHNOTE_BLOCK_LIVE_TSA", "1")
    if not os.environ.get("FLESHNOTE_TSA_CONFIG_DIR"):
        tmp_dir = tempfile.mkdtemp(prefix="fn_test_tsa_cfg_")
        atexit.register(shutil.rmtree, tmp_dir, True)
        os.environ["FLESHNOTE_TSA_CONFIG_DIR"] = tmp_dir
    return os.environ["FLESHNOTE_TSA_CONFIG_DIR"]


install_tsa_test_guard()

_BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

import tsa_client  # noqa: E402


class TestLiveTsaGuard(unittest.TestCase):
    def test_anchor_hash_default_url_blocked_before_network_or_token(self):
        with mock.patch.object(urllib.request, "urlopen") as mock_open, \
                mock.patch.object(tsa_client, "device_token") as mock_tok:
            with self.assertRaises(RuntimeError):
                tsa_client.anchor_hash("ab" * 32)
            mock_open.assert_not_called()
            mock_tok.assert_not_called()

    def test_anchor_hash_explicit_prod_url_blocked(self):
        with mock.patch.object(urllib.request, "urlopen") as mock_open, \
                mock.patch.object(tsa_client, "device_token") as mock_tok:
            with self.assertRaises(RuntimeError):
                tsa_client.anchor_hash("ab" * 32, tsa_url="https://api.fleshnote.org/tsa")
            mock_open.assert_not_called()
            mock_tok.assert_not_called()

    def test_external_tsa_token_blocked(self):
        with mock.patch.object(urllib.request, "urlopen") as mock_open:
            with self.assertRaises(RuntimeError):
                tsa_client.external_tsa_token("ab" * 32)
            mock_open.assert_not_called()

    def test_loopback_urls_allowed(self):
        tsa_client._check_live_tsa_allowed("http://127.0.0.1:8093/tsa")
        tsa_client._check_live_tsa_allowed("http://localhost:8093/tsa")

    def test_device_token_uses_isolated_config_dir(self):
        cfg_dir = os.environ["FLESHNOTE_TSA_CONFIG_DIR"]
        self.assertTrue(os.path.isdir(cfg_dir))
        self.assertEqual(tsa_client._config_dir(), cfg_dir)
        token = tsa_client.device_token()
        self.assertTrue(token)
        token_path = os.path.join(cfg_dir, "tsa_device_token")
        self.assertTrue(os.path.isfile(token_path))
        with open(token_path, "r", encoding="utf-8") as f:
            self.assertEqual(f.read().strip(), token)


if __name__ == "__main__":
    unittest.main()
