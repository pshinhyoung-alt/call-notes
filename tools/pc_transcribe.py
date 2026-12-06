"""통화·일반 녹음을 이 PC에서 글자로 바꾼다 (faster-whisper, 그래픽카드 사용, 무료·오프라인).

브라우저(call-notes)의 변환보다 훨씬 정확하고 빠른 큰 모델(large-v3-turbo)을 PC에서 돌린다.
결과는 call-notes의 "파일로 저장(.md)"과 같은 형식이라, 앱의 변환 탭 "PC에서 변환한 전사문 가져오기"로 바로 불러와
AI 정리·대장 저장·일정 등록을 이어서 할 수 있다.

사용:
    python tools/pc_transcribe.py "통화 녹음 홍길동_261203_121830.m4a"     # 파일 하나
    python tools/pc_transcribe.py D:\\녹음\\통화                               # 폴더 안의 녹음 전부
    python tools/pc_transcribe.py 파일1.m4a 파일2.m4a -o D:\\전사문            # 저장 위치 지정
    (Windows) transcribe-pc.bat 에 녹음 파일을 끌어다 놓아도 된다.

- 결과 파일은 기본으로 녹음이 있는 폴더의 '전사문' 폴더에 만든다. 이미 있으면 건너뛴다(--force 로 다시).
- 모델이 이미 내려받아져 있으면 인터넷을 쓰지 않는다. 없으면 한 번 내려받는다(large-v3-turbo 약 1.6GB).
- 통화 내용이 들어 있는 결과 파일은 이 저장소(GitHub) 폴더에 두지 마세요.
"""
from __future__ import annotations

import argparse
import os
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

KST = timezone(timedelta(hours=9))
AUDIO_EXT = {".m4a", ".mp3", ".wav", ".amr", ".3gp", ".aac", ".ogg", ".flac", ".mp4", ".opus", ".wma"}
OUT_DIRNAME = "전사문"
GPU_MODEL = "large-v3-turbo"
CPU_MODEL = "small"

# ── 파일 이름 읽기: 브라우저 앱(filename.js)과 같은 규칙 ──────────
_DATE_TIME = re.compile(r"(?<!\d)(\d{8}|\d{6})[_\s-](\d{6})(?!\d)")
_PHONE = re.compile(r"(?<!\d)0\d{1,2}-?\d{3,4}-?\d{4}(?!\d)")
_CALL_PREFIX = re.compile(r"^통화(?:\s*녹음)?(?:\s+|$)")


def parse_filename(name):
    """파일 이름에서 (종류 'call'|'memo', 상대방, 녹음 시작 (y, mo, d, hh, mi) 또는 None)을 읽는다."""
    base = re.sub(r"\.[^.]+$", "", name)
    kind = "call" if _CALL_PREFIX.match(base) or _PHONE.search(base) else "memo"
    dt = None
    m = _DATE_TIME.search(base)
    if m:
        ymd, hms = m.groups()
        long = len(ymd) == 8
        y = int(ymd[:4]) if long else 2000 + int(ymd[:2])
        o = 4 if long else 2
        mo, d = int(ymd[o:o + 2]), int(ymd[o + 2:o + 4])
        hh, mi = int(hms[:2]), int(hms[2:4])
        if 1 <= mo <= 12 and 1 <= d <= 31 and hh <= 23 and mi <= 59:
            dt = (y, mo, d, hh, mi)
    who = ""
    if kind == "call":
        who = _CALL_PREFIX.sub("", base, count=1)
        who = _DATE_TIME.sub("", who, count=1)
        who = re.sub(r"[_\s-]+$", "", who).strip()
    return kind, who, dt


def base_datetime(dt, mtime):
    """기준 일시 문자열 'YYYY-MM-DD HH:mm'. 파일 이름에서 못 읽으면 파일 수정 시각(한국 시간)을 쓴다."""
    if dt:
        y, mo, d, hh, mi = dt
        return f"{y:04d}-{mo:02d}-{d:02d} {hh:02d}:{mi:02d}"
    return datetime.fromtimestamp(mtime, tz=KST).strftime("%Y-%m-%d %H:%M")


def fmt_dur(sec):
    return f"{int(sec // 60)}분 {round(sec % 60)}초"


def render_md(name, kind, who, base, duration, text):
    """call-notes 앱의 '파일로 저장(.md)'과 같은 형식. 앱의 가져오기가 이 형식을 읽는다."""
    label = "통화 녹음" if kind == "call" else "일반 녹음"
    head = f"# {label}" + (f" - {who}" if who else "")
    return "\n".join([head, "", f"- 파일: {name}", f"- 기준 일시: {base}", f"- 길이: {fmt_dur(duration)}", "",
                      "## 전사문", "", text.strip(), ""])


def collect_files(paths, recursive=False):
    """파일·폴더 목록에서 녹음 파일만 모은다(이름순, 중복 없음)."""
    found, seen = [], set()
    for p in map(Path, paths):
        cands = []
        if p.is_dir():
            cands = sorted(p.rglob("*") if recursive else p.glob("*"))
        elif p.is_file():
            cands = [p]
        for f in cands:
            if f.is_file() and f.suffix.lower() in AUDIO_EXT and f.resolve() not in seen:
                seen.add(f.resolve())
                found.append(f)
    return found


# ── 모델 ─────────────────────────────────────────────────

def _add_cuda_dlls():
    """pip로 설치한 CUDA 라이브러리(nvidia-*-cu12)를 Windows가 찾을 수 있게 경로를 알려 준다."""
    if sys.platform != "win32":
        return
    for base in sys.path:
        root = Path(base) / "nvidia"
        if root.is_dir():
            for sub in root.glob("*/bin"):
                try:
                    os.add_dll_directory(str(sub))
                except OSError:
                    pass
                os.environ["PATH"] = str(sub) + os.pathsep + os.environ.get("PATH", "")


def load_model(model_name=None, device="auto"):
    """(모델, 설명) 을 돌려준다. 그래픽카드가 되면 large-v3-turbo(float16), 아니면 CPU용 small(int8)."""
    from faster_whisper import WhisperModel
    _add_cuda_dlls()
    gpu = False
    if device in ("auto", "cuda"):
        try:
            import ctranslate2
            gpu = ctranslate2.get_cuda_device_count() > 0
        except Exception:
            gpu = False
        if device == "cuda" and not gpu:
            raise SystemExit("[오류] 그래픽카드(CUDA)를 찾지 못했습니다. --device cpu 로 실행하세요.")
    use_dev, ctype = ("cuda", "float16") if gpu else ("cpu", "int8")
    name = model_name or (GPU_MODEL if gpu else CPU_MODEL)

    def make(dev, ct, local):
        return WhisperModel(name, device=dev, compute_type=ct, local_files_only=local)

    try:
        try:
            m = make(use_dev, ctype, True)          # 이미 내려받은 모델이면 인터넷을 쓰지 않는다
        except Exception:
            print(f"모델 '{name}'을 처음 내려받습니다(시간이 걸립니다)...", flush=True)
            m = make(use_dev, ctype, False)
    except Exception as e:
        if use_dev == "cuda":
            print(f"그래픽카드로 시작하지 못해 CPU로 바꿉니다({type(e).__name__}).", flush=True)
            return load_model(model_name or CPU_MODEL, "cpu")
        raise
    return m, f"{'그래픽카드' if use_dev == 'cuda' else 'CPU'}·{name}"


# ── 변환 ─────────────────────────────────────────────────

def transcribe_file(model, path, language="ko", prompt=None):
    """녹음 하나를 글로 바꾼다. 돌려주는 값: (글, 길이(초))."""
    segs, info = model.transcribe(
        str(path), language=language, vad_filter=True, beam_size=5,
        condition_on_previous_text=False,      # 이전 문장에 끌려 같은 말을 반복하는 현상을 줄인다
        initial_prompt=prompt,
    )
    text = " ".join(s.text.strip() for s in segs if s.text.strip())
    return text, float(getattr(info, "duration", 0.0) or 0.0)


def run(files, model, out_dir=None, language="ko", prompt=None, force=False, log=print):
    """files 를 차례로 변환해 .md 로 저장한다. 돌려주는 값: {'done':[...], 'skipped':[...], 'failed':[(파일, 사유)]}"""
    res = {"done": [], "skipped": [], "failed": [], "audio_sec": 0.0, "wall_sec": 0.0}
    for i, f in enumerate(files, 1):
        out = (Path(out_dir) if out_dir else f.parent / OUT_DIRNAME) / (f.stem + ".md")
        if out.exists() and not force:
            log(f"[{i}/{len(files)}] 건너뜀(이미 있음): {f.name}")
            res["skipped"].append(f)
            continue
        t0 = time.time()
        try:
            text, dur = transcribe_file(model, f, language, prompt)
        except Exception as e:                       # 파일 하나가 깨져도 나머지는 계속한다
            log(f"[{i}/{len(files)}] 실패: {f.name} ({type(e).__name__}: {str(e)[:80]})")
            res["failed"].append((f, f"{type(e).__name__}: {e}"))
            continue
        wall = time.time() - t0
        if not text.strip():
            log(f"[{i}/{len(files)}] 글을 찾지 못함(무음?): {f.name}")
            res["failed"].append((f, "글을 찾지 못함"))
            continue
        kind, who, dt = parse_filename(f.name)
        md = render_md(f.name, kind, who, base_datetime(dt, f.stat().st_mtime), dur, text)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(md, encoding="utf-8")
        res["done"].append(out)
        res["audio_sec"] += dur
        res["wall_sec"] += wall
        rtf = f"실시간의 {wall / dur:.2f}배" if dur else ""
        log(f"[{i}/{len(files)}] {f.name} ({fmt_dur(dur)}) → {wall:.1f}초 {rtf} → {out}")
    return res


def main(argv=None):
    ap = argparse.ArgumentParser(description="통화·일반 녹음을 이 PC에서 글자로 바꿉니다(무료·오프라인).")
    ap.add_argument("paths", nargs="+", help="녹음 파일 또는 폴더")
    ap.add_argument("-o", "--out", help="결과 저장 폴더(기본: 녹음이 있는 폴더의 '전사문')")
    ap.add_argument("-m", "--model", help=f"모델 이름(기본: 그래픽카드면 {GPU_MODEL}, 아니면 {CPU_MODEL}). 더 정확한 큰 모델은 large-v3")
    ap.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
    ap.add_argument("--language", default="ko", help="언어 코드(기본 ko)")
    ap.add_argument("--prompt", help="인식 힌트(자주 나오는 이름·용어를 적어 두면 도움이 될 수 있음)")
    ap.add_argument("-r", "--recursive", action="store_true", help="폴더 안의 하위 폴더도 찾기")
    ap.add_argument("--force", action="store_true", help="이미 있는 결과도 다시 만들기")
    a = ap.parse_args(argv)

    files = collect_files(a.paths, a.recursive)
    if not files:
        print("녹음 파일을 찾지 못했습니다. (지원: " + " ".join(sorted(AUDIO_EXT)) + ")")
        return 2
    print(f"녹음 {len(files)}개를 변환합니다. 모델을 불러오는 중...", flush=True)
    model, how = load_model(a.model, a.device)
    print(f"사용: {how}", flush=True)
    t0 = time.time()
    res = run(files, model, a.out, a.language, a.prompt, a.force)
    total = time.time() - t0
    print(f"\n완료 {len(res['done'])}개 · 건너뜀 {len(res['skipped'])}개 · 실패 {len(res['failed'])}개 · 총 {total:.0f}초"
          + (f" (녹음 {res['audio_sec'] / 60:.1f}분)" if res["audio_sec"] else ""))
    for f, why in res["failed"]:
        print(f"  실패: {f.name} — {why}")
    print("변환된 .md 파일을 call-notes 앱의 변환 탭 'PC에서 변환한 전사문 가져오기'로 불러오세요.")
    return 1 if res["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
