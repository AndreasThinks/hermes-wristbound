"""Check that a Hermes Agent source tree still offers what Hermes Wristbound relies on.

Usage: python hermes_contract.py <path to a hermes-agent checkout>

Wristbound talks to Hermes through its dashboard (REST, native sign-in, the /api/ws JSON-RPC
gateway) and loads the wristbound-voice plugin into it. None of that is a published, versioned
API, so this reads the Hermes source and fails, naming what moved, when one of those pieces is
renamed or removed. It only reads files: nothing is installed, imported or run.
"""

from __future__ import annotations

import ast
import re
import subprocess
import sys
from pathlib import Path

root = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
problems: list[str] = []
passed = 0


def sources(*dirs: str) -> str:
    text = []
    for d in dirs:
        base = root / d
        files = [base] if base.is_file() else sorted(base.rglob("*.py"))
        for f in files:
            if "/tests/" not in str(f):
                text.append(f.read_text(errors="replace"))
    return "\n".join(text)


def check(ok: bool, what: str) -> None:
    global passed
    if ok:
        passed += 1
    else:
        problems.append(what)


def function(path: str, name: str) -> ast.FunctionDef | None:
    file = root / path
    if not file.exists():
        return None
    for node in ast.walk(ast.parse(file.read_text())):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == name:
            return node
    return None


def hook_kwargs(hook: str) -> set[str]:
    """Keyword names passed wherever Hermes fires ``hook``."""
    found: set[str] = set()
    for f in (root / "agent").rglob("*.py"):
        tree = ast.parse(f.read_text(errors="replace"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and any(
                isinstance(a, ast.Constant) and a.value == hook for a in node.args
            ):
                found |= {k.arg for k in node.keywords if k.arg}
    return found


# -- gateway JSON-RPC (Android companion and Index plugin) -------------------------------------
gateway = sources("tui_gateway")
for method in ["session.resume", "session.create", "prompt.submit", "gateway.ping", "client.capabilities",
               "session.active_list", "approval.respond"]:
    check(f'"{method}"' in gateway, f"gateway method {method} not found in tui_gateway/")
for event in ["gateway.ready", "sessions.changed", "message.start", "message.delta", "message.complete", "tool.start"]:
    check(f'"{event}"' in gateway, f"gateway event {event} not found in tui_gateway/")

# -- canonical gateway params (pydantic models with extra="forbid": an unknown key is refused) ---
def class_fields(path: str, name: str) -> dict[str, str] | None:
    """Annotated fields of class ``name`` in ``path``, as source text, or None if it is gone."""
    file = root / path
    if not file.exists():
        return None
    for node in ast.walk(ast.parse(file.read_text())):
        if isinstance(node, ast.ClassDef) and node.name == name:
            return {n.target.id: ast.unparse(n.annotation) for n in node.body
                    if isinstance(n, ast.AnnAssign) and isinstance(n.target, ast.Name)}
    return None


contracts = "tui_gateway/contracts"
create = class_fields(f"{contracts}/canonical_sessions.py", "CanonicalCreateParams")
check(create is not None and "'gui'" in create.get("source", "").replace('"', "'"),
      f"session.create no longer accepts source 'gui' (CanonicalCreateParams.source: {create and create.get('source')})")
resume = class_fields(f"{contracts}/canonical_sessions.py", "CanonicalResumeParams")
for field in ["session_id", "omit_messages"]:
    check(resume is not None and field in resume, f"session.resume no longer takes {field} (CanonicalResumeParams)")
submit = class_fields(f"{contracts}/canonical_sessions.py", "CanonicalSubmitParams")
for field in ["submission_id", "queued", "text"]:
    check(submit is not None and field in submit, f"prompt.submit no longer takes {field} (CanonicalSubmitParams)")
respond = class_fields(f"{contracts}/canonical_sessions.py", "CanonicalApprovalParams")
for field in ["prompt_id", "choice", "include"]:
    check(respond is not None and field in respond, f"approval.respond no longer takes {field} (CanonicalApprovalParams)")
control = class_fields(f"{contracts}/canonical_sessions.py", "CanonicalControlParams")
check(control is not None and "execution_generation" in control,
      "approval.respond no longer takes execution_generation (CanonicalControlParams)")
snapshot = class_fields(f"{contracts}/canonical_sessions.py", "CanonicalSnapshot")
check(snapshot is not None and "prompts" in snapshot, "session.resume no longer returns prompts (CanonicalSnapshot)")
prompt = class_fields(f"{contracts}/canonical_sessions.py", "CanonicalPendingPrompt")
for field in ["kind", "prompt_id", "execution_generation", "choices", "command", "jobs"]:
    check(prompt is not None and field in prompt, f"a pending prompt no longer has {field} (CanonicalPendingPrompt)")
live = sources("gateway/session_active_list.py")
for status in ["waiting", "working", "starting", "idle"]:
    check(f"'{status}'" in live.replace('"', "'"), f"session.active_list no longer reports {status}")
admission = class_fields(f"{contracts}/canonical.py", "AdmissionStatus")
statuses = (admission or {}).get("status", "")
for status in ["queued", "started", "unknown", "terminal"]:
    check(f"'{status}'" in statuses.replace('"', "'"), f"admission status {status} is gone (AdmissionStatus.status: {statuses})")
check(set(re.findall(r"['\"](\w+)['\"]", statuses)) <= {"queued", "started", "unknown", "terminal"},
      f"admission has a status Wristbound does not handle (AdmissionStatus.status: {statuses})")
check('"session_authority"' in gateway, "gateway.ready no longer advertises session_authority")

# -- dashboard routes and sign-in --------------------------------------------------------------
web = sources("hermes_cli")
for route in ["/api/status", "/api/sessions", "/api/auth/providers", "/api/auth/ws-ticket", "/api/ws",
              "/api/files/stream", "/auth/native/authorize", "/auth/native/token", "/auth/native/refresh",
              "/auth/password-login", "/api/plugins"]:
    check(route in web, f"dashboard route {route} not found in hermes_cli/")
check("X-Hermes-Session-Token" in web, "the X-Hermes-Session-Token header is no longer read")

# The setup guide has people use the gateway's Webapp, on its default port (docs/INSTALL.md section 2).
listener = sources("gateway")
check(re.search(r"^DEFAULT_PORT = 9120$", listener, re.M) is not None, "the gateway Webapp's default port is no longer 9120")
check((root / "hermes_cli/subcommands/webapp.py").exists(), "the `hermes webapp` command is gone")

# -- plugin hooks (wristbound-voice) -----------------------------------------------------------
pre = hook_kwargs("pre_llm_call")
check(bool(pre), "pre_llm_call is no longer fired from agent/")
for kw in ["session_id", "turn_id", "user_message", "parent_session_id"]:
    check(not pre or kw in pre, f"pre_llm_call no longer passes {kw} (passes {sorted(pre)})")
post = hook_kwargs("post_llm_call")
check(bool(post), "post_llm_call is no longer fired from agent/")
for kw in ["session_id", "turn_id", "assistant_response"]:
    check(not post or kw in post, f"post_llm_call no longer passes {kw} (passes {sorted(post)})")

# -- what the voice plugin imports from Hermes -------------------------------------------------
tts = function("tools/tts_tool.py", "text_to_speech_tool")
check(tts is not None, "tools/tts_tool.py text_to_speech_tool is gone")
if tts is not None:
    params = {a.arg for a in tts.args.args + tts.args.kwonlyargs}
    for p in ["text", "output_path"]:
        check(p in params, f"text_to_speech_tool no longer takes {p} (takes {sorted(params)})")
check(function("hermes_state.py", "_default_db_path") is not None
      or function("hermes_constants.py", "get_hermes_home") is not None,
      "neither hermes_state._default_db_path nor hermes_constants.get_hermes_home exists")
check(function("hermes_constants.py", "get_default_hermes_root") is not None
      or function("hermes_constants.py", "get_hermes_home") is not None,
      "neither get_default_hermes_root nor get_hermes_home exists in hermes_constants.py")

# -- the transcript table the voice plugin reads ------------------------------------------------
ddl = re.search(r"CREATE TABLE IF NOT EXISTS messages \((.*?)\n\);", sources("persistence", "hermes_state.py"), re.S)
check(ddl is not None, "the messages table definition was not found")
if ddl:
    for col in ["id", "session_id", "role", "content", "timestamp"]:
        check(re.search(rf"^\s*{col}\s", ddl.group(1), re.M) is not None, f"messages table has no {col} column")

rev = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
print(f"Hermes {rev or '(unknown revision)'}: {passed} checks passed, {len(problems)} failed")
for p in problems:
    print(f"  - {p}")
sys.exit(1 if problems else 0)
