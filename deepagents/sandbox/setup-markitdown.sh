#!/usr/bin/env bash
set -euo pipefail

# Local PDF/DOCX conversion only. Isolate the upstream dependency set from
# DeepAgents' frozen runtime and from Graphify. No provider or OCR extras.
VERSION=0.1.10
WHEEL="markitdown-${VERSION}-py3-none-any.whl"
WHEEL_SHA256=06972598b8181beac613fb4187625516f88f9c541a62db667a53f0b7edba7a1d
INSTALL_ROOT=/opt/lcsp-markitdown
STAGING="$(mktemp -d)"
trap 'rm -rf -- "${STAGING}"' EXIT
python -m venv "${INSTALL_ROOT}"
"${INSTALL_ROOT}/bin/python" -m pip download --no-cache-dir --only-binary=:all: --no-deps \
    --dest "${STAGING}" "markitdown==${VERSION}"
printf '%s  %s\n' "${WHEEL_SHA256}" "${STAGING}/${WHEEL}" | sha256sum --check --strict
"${INSTALL_ROOT}/bin/python" -m pip install --no-cache-dir --only-binary=:all: "${STAGING}/${WHEEL}[pdf,docx]"
"${INSTALL_ROOT}/bin/python" -m pip check
"${INSTALL_ROOT}/bin/python" -m pip freeze --all | LC_ALL=C sort > "${INSTALL_ROOT}/installed-packages.txt"
sha256sum "${INSTALL_ROOT}/installed-packages.txt" | cut -d ' ' -f 1 > "${INSTALL_ROOT}/dependency-sha256"
# Exercise the actual DOCX converter before accepting the image, with no
# network service or model credentials.
env -i PATH="${INSTALL_ROOT}/bin:/usr/local/bin:/usr/bin:/bin" \
    OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 \
    "${INSTALL_ROOT}/bin/python" -I - <<'PY'
import io
import zipfile
from importlib.metadata import version
from markitdown import StreamInfo
from markitdown.converters import DocxConverter, PdfConverter
assert version("markitdown") == "0.1.10"
assert PdfConverter().accepts(io.BytesIO(b""), StreamInfo(extension=".pdf"))
stream = io.BytesIO()
with zipfile.ZipFile(stream, "w") as archive:
    archive.writestr("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
    archive.writestr("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
    archive.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>LCSP MarkItDown probe</w:t></w:r></w:p></w:body></w:document>')
stream.seek(0)
result = DocxConverter().convert(stream, StreamInfo(extension=".docx"))
assert "LCSP MarkItDown probe" in result.markdown
print("LCSP_MARKITDOWN_SMOKE_OK")
PY
