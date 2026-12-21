# Extract the same pinned tree from a local Git clone or a remote.
# Discard Git metadata so patches and builds see identical inputs.
stage() (
  local source=$1 revision=$2 dest=$3
  if [[ ! -d "$source" ]]; then
    local clone
    clone=$(mktemp -d)
    trap 'rm -rf -- "$clone"' EXIT
    git init -q --bare "$clone"
    git -C "$clone" fetch -q --depth 1 "$source" "$revision"
    source=$clone
  fi
  mkdir "$dest"
  git -C "$source" archive "$revision" | tar -x -C "$dest"
)
