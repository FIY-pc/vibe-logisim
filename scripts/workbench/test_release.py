"""Offline release tests. No tokens, runners or registry writes."""
from importlib.util import module_from_spec, spec_from_file_location
from io import BytesIO
import json
import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from zipfile import ZipFile

spec = spec_from_file_location("release", Path(__file__).with_name("release.py"))
release = module_from_spec(spec)
spec.loader.exec_module(release)
TAG = "v26.12.1"
SHA = "1" * 40


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(directory.name)
        self.enterContext(patch.dict(os.environ, {
            "GITHUB_EVENT_NAME": "push", "GITHUB_REF": f"refs/tags/{TAG}", "GITHUB_REF_NAME": TAG,
            "GITHUB_SHA": SHA, "GITHUB_REPOSITORY": release.REPO, "GITHUB_RUN_ID": "22",
            "GITHUB_RUN_ATTEMPT": "2", "GITHUB_STEP_SUMMARY": "summary", "GITHUB_OUTPUT": "output",
            "RUNNER_TEMP": directory.name,
        }, clear=True))
        self.enterContext(patch.object(release, "api", self.api))
        self.enterContext(patch.object(release, "download", self.download))
        self.enterContext(patch.object(release.subprocess, "run", self.upload))
        self.pypi = self.enterContext(patch.object(release, "urlopen", side_effect=self.registry))
        self.files = {f"desktop-{i}.zip": f"desktop-{i}".encode() for i in range(8)}
        self.files.update({f"wheel-{i}.whl": f"wheel-{i}".encode() for i in range(4)})
        self.files["SHA256SUMS"] = "".join(
            f"{release.sha256(data)}  {name}\n" for name, data in self.files.items()).encode()
        Path("dist").mkdir()
        Path("docs/releases").mkdir(parents=True)
        Path(f"docs/releases/{TAG}.md").write_text("Release notes\n")
        for name, data in self.files.items():
            (Path("dist") / name).write_bytes(data)
        self.assets = []
        self.uploads = []
        self.row = dict(id=90, tag_name=TAG, target_commitish=SHA, name=TAG,
                        draft=True, prerelease=False, body="Release notes", assets=self.assets)
        self.run_info = dict(event="push", path=release.WORKFLOW, head_branch=TAG, head_sha=SHA,
                             conclusion="success", repository={"full_name": release.REPO})
        self.ref = dict(ref=f"refs/tags/{TAG}", object=dict(type="commit", sha=SHA))
        self.rows = []
        self.patches = []
        self.published = []
        self.received = []
        release.main("prepare")
        self.assertEqual(Path("output").read_text(), "created=true\n")
        os.environ["GITHUB_OUTPUT"] = "publish-output"
        release.main("draft")
        self.assertCountEqual(self.uploads, self.files)
        self.uploads.clear()
        data = Path("review.json").read_bytes()
        buf = BytesIO()
        with ZipFile(buf, "w") as archive:
            archive.writestr("review.json", data)
        self.archive = buf.getvalue()
        self.artifact = dict(name=f"release-review-{TAG}-2", expired=False, size_in_bytes=len(self.archive),
                             workflow_run={"id": 22}, digest="sha256:" + release.sha256(self.archive))
        os.environ.update(GITHUB_EVENT_NAME="workflow_dispatch", APPROVE="true", REVIEW="42:" + release.sha256(data))

    def upload(self, args, *, check):
        self.assertTrue(check)
        path = args[8]
        name = path.name
        self.assertEqual(args, ["gh", "api", f"https://uploads.github.com/repos/{release.REPO}/releases/90/assets?name={name}",
                                "-X", "POST", "-H", "Content-Type: application/octet-stream", "--input",
                                Path("dist") / name, "--silent"])
        self.assertTrue(self.row["draft"])
        self.assertNotIn(name, [a["name"] for a in self.assets])
        self.assertEqual(json.loads(release.draft_record().read_text())["identity"]["release"], self.row["id"])
        data = path.read_bytes()
        self.assertEqual(data, self.files[name])
        self.assets.append(dict(id=len(self.assets) + 100, name=name, state="uploaded", size=len(data),
                                digest="sha256:" + release.sha256(data)))
        self.uploads.append(name)

    def api(self, path, *args):
        if path == f"git/ref/tags/{TAG}":
            return self.ref
        if path.startswith("git/tags/"):
            return dict(object=dict(type="commit", sha=SHA))
        if path == "releases?per_page=100":
            self.assertEqual(args, ("--paginate", "--slurp"))
            return [[], self.rows]
        if path == "releases":
            self.assertEqual(args, ("-X", "POST", "-f", f"tag_name={TAG}", "-f", f"target_commitish={SHA}",
                                    "-f", f"name={TAG}", "-F", f"body=@docs/releases/{TAG}.md", "-F", "draft=true"))
            self.assertFalse(self.rows)
            self.rows.append(self.row)
            return self.row
        if path == f"releases/{self.row['id']}/assets?per_page=100":
            return self.assets
        if path == f"actions/artifacts?name=release-draft-{TAG}":
            return {"artifacts": [{"workflow_run": {"id": 22}}]}
        if path == "actions/runs/22":
            return self.run_info
        if path == "actions/artifacts/42":
            return self.artifact
        if path == "actions/runs/22/attempts/2":
            return self.run_info
        if path == "releases/90":
            self.assertCountEqual(self.received, self.files.keys())
            self.assertEqual(args, ("-X", "PATCH", "-F", "draft=false"))
            self.patches.append(path)
            self.row["draft"] = False
            return self.row
        self.fail(f"Unexpected API call: {path}")

    def download(self, path, stream):
        if path == "actions/artifacts/42/zip":
            stream.write(self.archive)
        else:
            asset, = [a for a in self.assets if path == f"releases/assets/{a['id']}"]
            self.received.append(asset["name"])
            stream.write(self.files[asset["name"]])

    def registry(self, url, timeout):
        self.assertEqual(url, f"https://pypi.org/pypi/vibelogisim/{TAG[1:]}/json")
        if not self.published:
            raise HTTPError(url, 404, "No release", None, None)
        info = dict(name="vibelogisim", version=TAG[1:], yanked=False)
        return BytesIO(json.dumps(dict(info=info, urls=self.published)).encode())

    def on_pypi(self, count):
        self.row["draft"] = False
        for i in range(count):
            name = f"wheel-{i}.whl"
            self.published.append(dict(filename=name, packagetype="bdist_wheel", yanked=False,
                                       size=len(self.files[name]), digests={"sha256": release.sha256(self.files[name])}))

    def reject(self):
        with self.assertRaises(ValueError):
            release.main("publish")
        self.assertFalse(self.patches)
        self.assertFalse(Path("pending").exists())

    def test_create_then_explicitly_publish_same_13_files(self):
        self.assertTrue(self.row["draft"])
        self.assertFalse(self.pypi.called)
        release.main("publish")
        self.assertEqual(self.patches, ["releases/90"])
        self.assertFalse(self.row["draft"])
        self.assertEqual(Path("publish-output").read_text(), "missing=4\n")
        self.assertEqual({p.name: p.read_bytes() for p in Path("pending").iterdir()},
                         {n: data for n, data in self.files.items() if n.endswith(".whl")})

    def test_tag_preflight_refuses_updates_and_duplicate_builds(self):
        with patch.dict(os.environ, GITHUB_EVENT_NAME="push", NEW_TAG="false"):
            with self.assertRaisesRegex(ValueError, "Tag updates"):
                release.main("preflight")
            os.environ["NEW_TAG"] = "true"
            with self.assertRaisesRegex(ValueError, "original draft job"):
                release.main("preflight")
            with patch.dict(self.run_info, event="pull_request"):
                release.main("preflight")

    def retry_draft(self, attempt="3"):
        Path("review.json").unlink(missing_ok=True)
        with patch.dict(os.environ, GITHUB_EVENT_NAME="push", GITHUB_RUN_ATTEMPT=attempt):
            release.main("prepare")
            self.assertFalse(Path("publish-output").exists(), "A retry must not overwrite the saved draft record")
            release.main("draft")
        return json.loads(Path("review.json").read_text())

    def test_resume_after_interruption_during_asset_upload(self):
        self.assets.clear()
        def disconnect(args, **kwargs):
            self.upload(args, **kwargs)
            if len(self.uploads) == 5:
                raise ConnectionError("Upload response lost")
        with patch.object(release.subprocess, "run", disconnect), self.assertRaises(ConnectionError):
            self.retry_draft()
        self.assertFalse(Path("review.json").exists())
        original = list(self.assets)
        review = self.retry_draft("4")
        self.assertEqual(self.assets[:5], original)
        self.assertCountEqual(self.uploads, self.files)
        self.assertEqual(review["attempt"], 4)
        self.assertEqual(review["identity"]["release"], 90)
        self.assertTrue(self.row["draft"])

    def test_resume_after_receipt_upload_failure_rechecks_without_writing_assets(self):
        original = json.loads(Path("review.json").read_text())
        self.assertEqual(self.retry_draft(), dict(original, attempt=3))
        self.assertFalse(self.uploads)
        self.assertFalse(self.patches)
        self.assertTrue(self.row["draft"])

    def test_no_recovery_after_create_without_saved_record(self):
        self.assets.clear()
        self.rows.clear()
        release.draft_record().unlink()
        def disconnect(path, *args):
            result = self.api(path, *args)
            if path == "releases":
                raise ConnectionError("Draft creation response lost")
            return result
        with patch.object(release, "api", disconnect), self.assertRaises(ConnectionError):
            self.retry_draft()
        with self.assertRaisesRegex(ValueError, "without a draft record"):
            self.retry_draft("4")
        self.assertFalse(Path("review.json").exists())
        self.assertFalse(self.uploads)
        self.assertEqual(self.rows, [self.row])

    def test_resume_rejects_changed_identity_or_files_before_any_write(self):
        missing = self.assets.pop()
        for target, changes in [
            (os.environ, {"GITHUB_RUN_ID": "23"}),
            (os.environ, {"GITHUB_SHA": "3"*40}),
            (self.ref, {"object": dict(type="tag", sha="4"*40)}),
            (self.row, {"id": 100}),
            (self.row, {"draft": False}),
            (self.row, {"tag_name": "v26.12.2"}),
            (self.row, {"body": "other notes"}),
            (self.assets[-1], {"digest": "sha256:" + "f"*64}),
            (self.assets[-1], {"state": "starter"}),
        ]:
            with self.subTest(changes=changes), patch.dict(target, changes), self.assertRaises(ValueError):
                self.retry_draft()
        with self.assertRaisesRegex(ValueError, "first attempt"):
            self.retry_draft("1")
        for name in (missing["name"], "SHA256SUMS"):
            path = Path("dist") / name
            path.write_bytes(b"changed")
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.retry_draft()
            path.write_bytes(self.files[name])
        self.assertFalse(Path("review.json").exists())
        self.assertFalse(self.uploads)
        self.assertFalse(self.patches)

    def test_read_only_inspection_checks_pypi_after_publication(self):
        args = ["release.py", "inspect", TAG, os.environ["REVIEW"], "dist/checked"]
        with patch.object(sys, "argv", args), patch.object(release.subprocess, "check_output", return_value=SHA):
            release.main("inspect")
            self.assertEqual(len(list(Path(args[-1]).iterdir())), 13)
            self.assertFalse(self.pypi.called)
            with self.assertRaises(FileExistsError):
                release.main("inspect")
            self.on_pypi(4)
            args[-1] = "published"
            release.main("inspect")
            self.published.pop()
            args[-1] = "incomplete"
            with self.assertRaisesRegex(ValueError, "missing reviewed"):
                release.main("inspect")
        self.assertFalse(self.patches)
        self.assertFalse(Path("pending").exists())

    def test_change_at_publication_blocks_pypi(self):
        def publish_then_change(path, *args):
            row = self.api(path, *args)
            if path == "releases/90":
                self.assets[-1]["id"] = 9999
            return row
        with patch.object(release, "api", publish_then_change):
            with self.assertRaisesRegex(ValueError, "Published release differs"):
                release.main("publish")
        self.assertEqual(self.patches, ["releases/90"])
        self.assertFalse(Path("pending").exists())

    def test_no_replacement_or_duplicate_release(self):
        with patch.dict(os.environ, GITHUB_EVENT_NAME="push"):
            release.draft_record().unlink()
            with self.assertRaisesRegex(ValueError, "already exists"):
                release.main("prepare")
        self.rows.append(self.row.copy())
        self.reject()

    def test_reject_incorrect_source_and_approval(self):
        for key, value in [("GITHUB_EVENT_NAME", "push"), ("APPROVE", "false"), ("REVIEW", "42:" + "f"*64),
                           ("GITHUB_REPOSITORY", "example/fork"), ("GITHUB_REF", f"refs/heads/{TAG}")]:
            with self.subTest(key=key), patch.dict(os.environ, {key: value}):
                self.reject()
        for key, value in [("path", "unrelated.yml"), ("event", "workflow_dispatch"),
                           ("head_branch", "main"), ("head_sha", "f"*40), ("conclusion", "failure")]:
            with self.subTest(key=key), patch.dict(self.run_info, {key: value}):
                self.reject()
        for key, value in [("expired", True), ("digest", "sha256:" + "f"*64), ("workflow_run", {"id": 99}),
                           ("name", f"release-review-{TAG}-3")]:
            with self.subTest(key=key), patch.dict(self.artifact, {key: value}):
                self.reject()
        self.assertFalse(self.received)

    def test_moved_tag_replaced_manifest_or_changed_release(self):
        for obj in [dict(type="commit", sha="2"*40), dict(type="tag", sha="3"*40)]:
            with patch.dict(self.ref, object=obj):
                self.reject()
        for key, value in [("body", "Different notes"), ("prerelease", True), ("target_commitish", "main")]:
            with patch.dict(self.row, {key: value}):
                self.reject()
        for asset in (self.assets[0], self.assets[-1]):
            for key, value in [("id", 88), ("digest", "sha256:" + "0"*64), ("name", "../file"), ("state", "starter")]:
                with self.subTest(key=key), patch.dict(asset, {key: value}):
                    self.reject()
        with patch.object(self, "assets", self.assets[:-1]):
            self.reject()
        with patch.object(self, "assets", self.assets + [self.assets[-1]]):
            self.reject()
        self.assertFalse(self.received)

    def test_bad_download_even_if_metadata_unchanged(self):
        for name in ("SHA256SUMS", "wheel-1.whl", "desktop-5.zip"):
            with patch.dict(self.files, {name: b"x" * len(self.files[name])}):
                self.reject()
        self.assertFalse(self.pypi.called)

    def test_change_during_verification_blocks_publication(self):
        def replace_asset(*args, **kwargs):
            self.assets[0]["id"] = 900
            return self.registry(*args, **kwargs)
        self.pypi.side_effect = replace_asset
        self.reject()

    def test_resume_only_matching_missing_wheels(self):
        self.on_pypi(2)
        release.main("publish")
        self.assertFalse(self.patches)
        self.assertEqual({p.name for p in Path("pending").iterdir()}, {"wheel-2.whl", "wheel-3.whl"})

    def test_completed_release_needs_no_upload(self):
        self.on_pypi(4)
        release.main("publish")
        self.assertFalse(self.patches)
        self.assertFalse(Path("pending").exists())
        self.assertEqual(Path("publish-output").read_text(), "missing=0\n")

    def test_pypi_collisions_and_unavailable_registry_fail_closed(self):
        self.on_pypi(1)
        with patch.dict(self.row, draft=True):
            self.reject()
        for key, value in [("digests", {"sha256": "0"*64}), ("filename", "extra.whl"), ("yanked", True)]:
            with patch.dict(self.published[0], {key: value}):
                self.reject()
        self.published.append(self.published[0].copy())
        self.reject()
        self.pypi.side_effect = HTTPError("", 503, "Unavailable", None, None)
        with self.assertRaises(HTTPError):
            release.main("publish")
        self.assertFalse(Path("pending").exists())


if __name__ == "__main__":
    unittest.main()
