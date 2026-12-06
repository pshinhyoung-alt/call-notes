"""PC 변환 도구 시험. 진짜 Whisper 모델이나 오디오 없이 가짜 모델로 로직만 확인한다.
실행: python -m unittest discover -s tools -v
"""
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import pc_transcribe as T  # noqa: E402

FIXTURE = Path(__file__).resolve().parents[1] / "test" / "fixtures" / "pc-sample.md"


class Seg:
    def __init__(self, text):
        self.text = text


class Info:
    def __init__(self, duration):
        self.duration = duration


class FakeModel:
    """transcribe() 호출을 기록하고 정해 둔 결과를 돌려준다. 'boom' 이름의 파일은 오류를 낸다."""
    def __init__(self, texts=None, duration=271.4):
        self.calls = []
        self.texts = texts or {}
        self.duration = duration

    def transcribe(self, path, **kw):
        self.calls.append((path, kw))
        name = Path(path).name
        if "boom" in name:
            raise RuntimeError("파일이 깨졌습니다")
        parts = self.texts.get(name, ["안녕하세요.", " 내일 봬요. "])
        return iter(Seg(p) for p in parts), Info(self.duration)


class FileName(unittest.TestCase):
    def test_삼성_통화_파일명(self):
        self.assertEqual(T.parse_filename("통화 홍길동상사_261203_121830.m4a"), ("call", "홍길동상사", (2026, 12, 3, 12, 18)))
        self.assertEqual(T.parse_filename("통화 010-1234-5678_261124_122155.m4a"), ("call", "010-1234-5678", (2026, 11, 24, 12, 21)))
        self.assertEqual(T.parse_filename("통화 녹음 홍길동_241206_153000.m4a"), ("call", "홍길동", (2024, 12, 6, 15, 30)))
        self.assertEqual(T.parse_filename("통화 01012345678_241206_153000.m4a")[:2], ("call", "01012345678"))

    def test_일반_녹음(self):
        self.assertEqual(T.parse_filename("Voice 241206_153000.m4a"), ("memo", "", (2024, 12, 6, 15, 30)))
        self.assertEqual(T.parse_filename("20241206_153000.m4a"), ("memo", "", (2024, 12, 6, 15, 30)))
        self.assertEqual(T.parse_filename("음성 녹음 12.m4a"), ("memo", "", None))

    def test_잘못된_날짜와_통화로_오인_방지(self):
        self.assertEqual(T.parse_filename("녹음_241301_153000.m4a")[2], None)              # 13월
        self.assertEqual(T.parse_filename("통화상담 메모_261203_121830.m4a")[0], "memo")   # '통화'가 단어 일부

    def test_기준_일시는_이름에서_없으면_수정시각_한국시간(self):
        mtime = datetime(2026, 12, 3, 3, 18, tzinfo=timezone.utc).timestamp()   # 한국 12:18
        self.assertEqual(T.base_datetime(None, mtime), "2026-12-03 12:18")
        self.assertEqual(T.base_datetime((2026, 1, 2, 3, 4), mtime), "2026-01-02 03:04")


class Format(unittest.TestCase):
    def test_길이_표기(self):
        self.assertEqual(T.fmt_dur(271.4), "4분 31초")
        self.assertEqual(T.fmt_dur(5), "0분 5초")

    def test_md가_앱의_저장_형식과_정확히_같다(self):  # 같은 파일을 node 쪽 시험(test/transcript-import.test.mjs)도 읽는다
        md = T.render_md("통화 홍길동상사_261203_121830.m4a", "call", "홍길동상사", "2026-12-03 12:18", 271.4,
                         " 내일 오전 10시에 강남역에서 계약서 확인하기로 했어요. 견적서는 금요일까지 보내주세요. ")
        self.assertEqual(md, FIXTURE.read_text(encoding="utf-8").replace("\r\n", "\n"))

    def test_일반_녹음_제목(self):
        md = T.render_md("Voice 1.m4a", "memo", "", "2026-12-03 12:18", 10, "본문")
        self.assertTrue(md.startswith("# 일반 녹음\n\n- 파일: Voice 1.m4a"))


class Collect(unittest.TestCase):
    def test_파일과_폴더에서_녹음만_모음(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / "a.m4a").write_bytes(b"x")
            (d / "b.txt").write_text("x")
            (d / "sub").mkdir()
            (d / "sub" / "c.MP3").write_bytes(b"x")
            self.assertEqual([f.name for f in T.collect_files([d])], ["a.m4a"])
            self.assertEqual(sorted(f.name for f in T.collect_files([d], recursive=True)), ["a.m4a", "c.MP3"])
            self.assertEqual([f.name for f in T.collect_files([d / "a.m4a", d])], ["a.m4a"])   # 중복 제거
            self.assertEqual(T.collect_files([d / "없는파일.m4a"]), [])


class Run(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.logs = []

    def audio(self, name):
        p = self.dir / name
        p.write_bytes(b"x")
        return p

    def go(self, files, model, **kw):
        return T.run(files, model, log=self.logs.append, **kw)

    def test_기본_저장_위치와_내용(self):
        f = self.audio("통화 홍길동_261203_121830.m4a")
        m = FakeModel()
        res = self.go([f], m)
        out = self.dir / "전사문" / "통화 홍길동_261203_121830.md"
        self.assertEqual(res["done"], [out])
        md = out.read_text(encoding="utf-8")
        self.assertIn("# 통화 녹음 - 홍길동", md)
        self.assertIn("- 파일: 통화 홍길동_261203_121830.m4a", md)
        self.assertIn("- 기준 일시: 2026-12-03 12:18", md)
        self.assertIn("- 길이: 4분 31초", md)
        self.assertTrue(md.rstrip().endswith("안녕하세요. 내일 봬요."), "조각들을 공백으로 이어 붙이고 바깥 공백은 정리")

    def test_변환_옵션(self):
        f = self.audio("a.m4a")
        m = FakeModel()
        self.go([f], m, prompt="힌트")
        kw = m.calls[0][1]
        self.assertEqual((kw["language"], kw["vad_filter"], kw["beam_size"], kw["condition_on_previous_text"], kw["initial_prompt"]),
                         ("ko", True, 5, False, "힌트"))

    def test_이미_있으면_건너뛰고_force면_다시(self):
        f = self.audio("a.m4a")
        m = FakeModel()
        self.go([f], m)
        res = self.go([f], m)
        self.assertEqual((len(res["done"]), len(res["skipped"]), len(m.calls)), (0, 1, 1))
        res = self.go([f], m, force=True)
        self.assertEqual((len(res["done"]), len(m.calls)), (1, 2))

    def test_파일_하나가_실패해도_나머지는_계속(self):
        a, b, c = self.audio("a.m4a"), self.audio("boom.m4a"), self.audio("c.m4a")
        res = self.go([a, b, c], FakeModel())
        self.assertEqual([p.stem for p in res["done"]], ["a", "c"])
        self.assertEqual(len(res["failed"]), 1)
        self.assertIn("깨졌", res["failed"][0][1])

    def test_글이_없으면_실패로_표시하고_파일을_만들지_않음(self):
        f = self.audio("a.m4a")
        res = self.go([f], FakeModel(texts={"a.m4a": ["  ", ""]}))
        self.assertEqual((res["done"], len(res["failed"])), ([], 1))
        self.assertFalse((self.dir / "전사문").exists())

    def test_저장_폴더_지정(self):
        f = self.audio("a.m4a")
        out_dir = self.dir / "결과"
        res = self.go([f], FakeModel(), out_dir=out_dir)
        self.assertEqual(res["done"], [out_dir / "a.md"])

    def test_BOM_없이_UTF8로_저장(self):
        f = self.audio("a.m4a")
        self.go([f], FakeModel())
        self.assertNotEqual((self.dir / "전사문" / "a.md").read_bytes()[:3], b"\xef\xbb\xbf")

    def test_main은_녹음이_없으면_안내하고_2를_돌려줌(self):
        self.assertEqual(T.main([str(self.dir)]), 2)


if __name__ == "__main__":
    unittest.main()
