"""Resolved-environment contract checks for declared backend dependencies."""

from importlib import metadata
from pathlib import Path
import re
import tomllib

SRC_ROOT = Path(__file__).resolve().parents[1]
PYPROJECT_PATH = SRC_ROOT / "pyproject.toml"
REQUIREMENTS_PATH = SRC_ROOT / "requirements.txt"

_REQ_NAME_RE = re.compile(r"^\s*([A-Za-z0-9_.-]+)")


def _normalize_dist(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def _parse_req_names(lines: list[str]) -> set[str]:
    names: set[str] = set()
    for line in lines:
        stripped = line.split("#", 1)[0].strip()
        if not stripped:
            continue
        match = _REQ_NAME_RE.match(stripped)
        if match:
            names.add(_normalize_dist(match.group(1)))
    return names


def test_pyproject_and_requirements_dependencies_stay_aligned():
    data = tomllib.loads(PYPROJECT_PATH.read_text(encoding="utf-8"))
    pyproject_deps = _parse_req_names(data["project"]["dependencies"])
    req_deps = _parse_req_names(REQUIREMENTS_PATH.read_text(encoding="utf-8").splitlines())
    assert pyproject_deps == req_deps


def test_declared_runtime_and_dev_dependencies_are_resolved():
    data = tomllib.loads(PYPROJECT_PATH.read_text(encoding="utf-8"))
    declared = _parse_req_names(
        list(data["project"]["dependencies"])
        + list(data["project"].get("optional-dependencies", {}).get("dev", []))
    )
    missing = []
    for dist_name in sorted(declared):
        try:
            metadata.version(dist_name)
        except metadata.PackageNotFoundError:
            missing.append(dist_name)
    assert not missing, f"Unresolved backend dependencies in active environment: {missing}"
