# Sourced only for Claude PostToolUse. Failure means run the normal launcher.
# No stdin reads: the original event must still be available on fallback.
_trellis_plain_specs() {
  local file head
  [[ -d $1 && -r $1 && -x $1 && ! -L $1 ]] || return 1
  for file in "$1"/*; do
    [[ ! -L $file ]] || return 1
    if [[ -d $file ]]; then
      _trellis_plain_specs "$file" || return 1
    elif [[ $file == *.[mM][dD] ]]; then
      [[ -f $file && -r $file ]] || return 1
      # Only ordinary prose is safe to skip. Any frontmatter needs Python.
      IFS= read -r -N 3 head < "$file" || return 1
      [[ $head != --- && $head != $'\xef\xbb\xbf' ]] || return 1
    fi
  done
}

_trellis_empty_event() {
  local LC_ALL=C file
  [[ -z ${GLOBIGNORE-} && $- != *f* ]] || return 1
  shopt -s dotglob nullglob || return 1
  _trellis_plain_specs .trellis/spec || return 1
  for file in .claude/hooks/inject-spec-context.py .trellis/scripts/common/spec_match.py .trellis/scripts/python.cjs; do
    [[ -f $file && ! -L $file ]] || return 1
  done
  sha256sum --check --status 2>/dev/null <<'TRELLIS_HASHES'
{{SPEC_CHECKSUMS}}
TRELLIS_HASHES
}
_trellis_empty_event
