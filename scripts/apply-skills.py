#!/usr/bin/env python3
"""
Synchronize Nest's canonical skills into agent-specific delivery wrappers.

Canonical skills live in /opt/nest/skills/<name>/SKILL.md. Claude Code receives
them through a local marketplace plugin whose skill entries are symlinks back to
the canonical directories.

Domain flavors are a second, nested namespace: /opt/nest/skills/flavors/<name>/SKILL.md.
apply-skills.py recurses exactly one level into flavors/ and links each flavor under
its bare name, so the delivered skill name matches its SKILL.md frontmatter. See the
2026-07-16 amendment in docs/ADR-002-skill-delivery.md.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SKILLS_DIR = ROOT / "skills"
CLAUDE_MARKETPLACE_DIR = ROOT / "integrations/claude/marketplace"
CLAUDE_PLUGIN_DIR = CLAUDE_MARKETPLACE_DIR / "plugins/nest-skills"
CLAUDE_PLUGIN_SKILLS_DIR = CLAUDE_PLUGIN_DIR / "skills"

# Nested namespace directories under skills/. Recursed exactly one level deep.
# The container itself holds no SKILL.md and is never delivered as a skill.
NAMESPACE_DIRS = ("flavors",)


def skill_dirs() -> list[Path]:
    """Canonical skill directories: top-level skills plus one level inside each namespace."""
    if not SKILLS_DIR.exists():
        return []

    found: list[Path] = []
    for path in SKILLS_DIR.iterdir():
        if not path.is_dir():
            continue
        if path.name in NAMESPACE_DIRS:
            # Namespace container: recurse one level, never link the container itself.
            found.extend(
                child for child in path.iterdir()
                if child.is_dir() and (child / "SKILL.md").is_file()
            )
        elif (path / "SKILL.md").is_file():
            found.append(path)
    return sorted(found)


def link_names(skills: list[Path]) -> dict[str, Path]:
    """Map delivered link name -> canonical dir, rejecting collisions.

    Flavors are linked under their bare name so the delivered skill name matches
    SKILL.md frontmatter. That makes skills/flavors/<x> and skills/<x> collide, which
    must fail loudly rather than have one silently overwrite the other.
    """
    mapping: dict[str, Path] = {}
    for skill in skills:
        existing = mapping.get(skill.name)
        if existing is not None:
            raise SystemExit(
                f"Skill name collision: {existing} and {skill} both deliver as '{skill.name}'. "
                f"Rename one; a link can only point at a single canonical directory."
            )
        mapping[skill.name] = skill
    return mapping


def require_frontmatter(skill: Path) -> None:
    text = (skill / "SKILL.md").read_text(encoding="utf-8")
    if not text.startswith("---\n"):
        raise SystemExit(f"{skill}/SKILL.md is missing YAML frontmatter")
    frontmatter = text.split("---\n", 2)[1]
    for field in ("name:", "description:"):
        if field not in frontmatter:
            raise SystemExit(f"{skill}/SKILL.md frontmatter is missing {field}")


def sync_claude_symlinks() -> list[str]:
    CLAUDE_PLUGIN_SKILLS_DIR.mkdir(parents=True, exist_ok=True)
    expected = link_names(skill_dirs())

    for skill in expected.values():
        require_frontmatter(skill)

    for child in CLAUDE_PLUGIN_SKILLS_DIR.iterdir():
        if child.name not in expected:
            if child.is_symlink() or child.is_file():
                child.unlink()
            elif child.is_dir():
                raise SystemExit(f"Refusing to remove non-symlink directory: {child}")

    changed = []
    for name, target in expected.items():
        link = CLAUDE_PLUGIN_SKILLS_DIR / name
        if link.is_symlink() and link.resolve() == target.resolve():
            continue
        if link.exists() or link.is_symlink():
            if link.is_dir() and not link.is_symlink():
                raise SystemExit(f"Refusing to replace non-symlink directory: {link}")
            link.unlink()
        # The link's own depth is fixed, so a nested canonical dir only lengthens
        # the tail: ../../../../../../skills/flavors/<name>. No extra '../'.
        relative_target = Path("../../../../../../skills") / target.relative_to(SKILLS_DIR)
        link.symlink_to(relative_target)
        if not (link / "SKILL.md").is_file():
            raise SystemExit(f"Created broken Claude skill link: {link} -> {relative_target}")
        changed.append(name)
    return changed


def run(command: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(command, check=False, text=True, capture_output=True)


def validate_with_claude() -> None:
    if not shutil.which("claude"):
        print("claude not found; skipped Claude plugin validation", file=sys.stderr)
        return
    result = run(["claude", "plugin", "validate", str(CLAUDE_PLUGIN_DIR)])
    if result.returncode != 0:
        sys.stderr.write(result.stdout)
        sys.stderr.write(result.stderr)
        raise SystemExit(result.returncode)
    print(result.stdout.strip())


def install_claude_plugin() -> None:
    if not shutil.which("claude"):
        raise SystemExit("claude not found; cannot install Claude plugin")

    known = Path.home() / ".claude/plugins/known_marketplaces.json"
    marketplace_known = False
    if known.exists():
        data = json.loads(known.read_text(encoding="utf-8"))
        marketplace_known = data.get("nest-local", {}).get("installLocation") == str(CLAUDE_MARKETPLACE_DIR)

    if not marketplace_known:
        result = run(["claude", "plugin", "marketplace", "add", str(CLAUDE_MARKETPLACE_DIR)])
        if result.returncode != 0 and "already exists" not in (result.stdout + result.stderr):
            sys.stderr.write(result.stdout)
            sys.stderr.write(result.stderr)
            raise SystemExit(result.returncode)
        print(result.stdout.strip())

    result = run(["claude", "plugin", "install", "nest-skills@nest-local", "--scope", "user"])
    if result.returncode != 0 and "already installed" not in (result.stdout + result.stderr):
        sys.stderr.write(result.stdout)
        sys.stderr.write(result.stderr)
        raise SystemExit(result.returncode)
    print(result.stdout.strip())


def main() -> None:
    parser = argparse.ArgumentParser(description="Apply Nest skills to supported agent wrappers.")
    parser.add_argument("--install-claude", action="store_true", help="register the local Claude marketplace and install nest-skills")
    parser.add_argument("--no-validate", action="store_true", help="skip Claude plugin validation")
    args = parser.parse_args()

    changed = sync_claude_symlinks()
    print(f"Synced {len(skill_dirs())} Claude skill link(s).")
    if changed:
        print("Updated links: " + ", ".join(changed))

    if not args.no_validate:
        validate_with_claude()

    if args.install_claude:
        install_claude_plugin()


if __name__ == "__main__":
    main()
