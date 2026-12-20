"""Pytest bootstrap ensuring live TSA requests are blocked across all backend tests."""

import os
import sys

_BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from test_00_tsa_guard import install_tsa_test_guard

install_tsa_test_guard()
