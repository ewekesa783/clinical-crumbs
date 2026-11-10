#!/usr/bin/env python3
"""Prepare verified, individually addressable web content from a published release."""

import argparse
import hashlib
import json
import urllib.request
import zipfile
from pathlib import Path


RELEASE_URL = (
    "https://pub-f80975d431f14276b16996ee0ed3ff7c.r2.dev/release.json"
)


def canonical_json(value):
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def fail(message):
    raise ValueError(message)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--source",
        type=Path,
        default=Path("assets/bootstrap/medvault-starter-library.zip"),
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=Path("build/web-content-v7.4"),
    )
    args = parser.parse_args()

    if not args.source.is_file():
        fail(f"Source archive not found: {args.source}")
    if args.output.exists():
        fail(f"Output already exists; refusing to overwrite: {args.output}")

    print("Fetching published release descriptor...")
    request = urllib.request.Request(
        RELEASE_URL, headers={"User-Agent": "ClinicalCrumbs-WebContent/1.0"}
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        release_bytes = response.read()

    release = json.loads(release_bytes)
    required = {
        "schemaVersion", "contentVersion", "archiveUrl",
        "archiveSha256", "manifest",
    }
    if not isinstance(release, dict) or not required.issubset(release):
        fail("Published release descriptor has an unexpected structure.")

    with zipfile.ZipFile(args.source) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)):
            fail("Source archive contains duplicate entry names.")

        pack = json.loads(archive.read("curriculum-pack.json"))
        metadata = json.loads(archive.read("resources/metadata.json"))
        manifest = json.loads(archive.read("content-manifest.json"))

        if manifest != release["manifest"]:
            fail("Local content manifest differs from the published manifest.")

        if manifest["contentVersion"] != release["contentVersion"]:
            fail("Content version mismatch.")

        if pack["manifest"]["packUuid"] != manifest["sourcePackUuid"]:
            fail("Curriculum pack UUID mismatch.")

        if pack["manifest"]["version"] != manifest["sourcePackVersion"]:
            fail("Curriculum pack version mismatch.")

        taxonomy = pack["taxonomyNodes"]
        taxonomy_hashes = {
            item["uuid"]: item["sha256"] for item in manifest["taxonomy"]
        }

        if len(taxonomy) != len(taxonomy_hashes):
            fail("Taxonomy entry count mismatch.")

        for node in taxonomy:
            expected = taxonomy_hashes.get(node["uuid"])
            if expected != sha256(canonical_json(node)):
                fail(f"Taxonomy checksum mismatch: {node['uuid']}")

        resource_entries = {
            item["uuid"]: item for item in manifest["resources"]
        }
        if len(metadata) != len(resource_entries):
            fail("Resource metadata count mismatch.")

        files = {
            "curriculum-pack.json": archive.read("curriculum-pack.json"),
            "resources/metadata.json": archive.read("resources/metadata.json"),
            "content-manifest.json": archive.read("content-manifest.json"),
        }

        for item in metadata:
            uuid = item["uuid"]
            entry = resource_entries.get(uuid)
            if entry is None:
                fail(f"Resource missing from manifest: {uuid}")

            path = item["archivePath"]
            if path != entry["archivePath"]:
                fail(f"Resource path mismatch: {uuid}")

            data = archive.read(path)

            if len(data) != entry["fileSizeBytes"]:
                fail(f"Resource size mismatch: {uuid}")

            if sha256(data) != entry["sha256"]:
                fail(f"Resource checksum mismatch: {uuid}")

            files[path] = data

        if len(files) != 93:
            fail(f"Unexpected deployment file count: {len(files)}")

    print("All manifest, taxonomy and resource checks passed.")
    args.output.mkdir(parents=True)

    for relative_path, data in files.items():
        destination = args.output / relative_path
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(data)

    (args.output / "release.json").write_bytes(release_bytes)

    print(f"Prepared deployment: {args.output}")
    print(f"Content version: {release['contentVersion']}")
    print(f"Taxonomy nodes: {len(taxonomy)}")
    print(f"Resources: {len(metadata)}")
    print(f"Files prepared: {len(files) + 1}")
    print("Published release descriptor preserved unchanged.")


if __name__ == "__main__":
    main()
