#!/usr/bin/env bash

cleanup_temp_paths_locally() {
  [[ ! -v CI ]]
}

cleanup_temp_path() {
  if cleanup_temp_paths_locally; then
    rm -rf -- "$1"
  fi
}
