#!/usr/bin/env bash
# Fetches the pinned dependencies into lib/ (gitignored).
set -euo pipefail
cd "$(dirname "$0")"
TACIT_COMMIT=39f13cc47f8a6ffd1a2746143b64580860de5fbb   # src-company/tacit
GK_SDK_COMMIT=v0.2.0                                    # gas-killer/solidity-sdk

[ -d lib/forge-std ] || git clone -q --depth 1 --branch v1.16.1 https://github.com/foundry-rs/forge-std lib/forge-std
[ -d lib/solady ]    || git clone -q --depth 1 --branch v0.1.26 https://github.com/Vectorized/solady lib/solady
[ -d lib/solidity-sdk ] || git clone -q https://github.com/gas-killer/solidity-sdk lib/solidity-sdk
# An earlier setup may have left another SDK version checked out: move it to the pin.
if [ "$(git -C lib/solidity-sdk rev-parse HEAD)" != "$(git -C lib/solidity-sdk rev-parse -q --verify "$GK_SDK_COMMIT^{commit}" || true)" ]; then
  git -C lib/solidity-sdk fetch -q --tags origin
  git -C lib/solidity-sdk checkout -q "$GK_SDK_COMMIT"
fi
git -C lib/solidity-sdk submodule update -q --init --depth 1 lib/openzeppelin-contracts
if [ ! -d lib/tacit/dapp ]; then
  # The client half of Tacit: the wallet library, prover and ceremony artifacts.
  tmp=$(mktemp -d)
  git clone -q --filter=blob:none --no-checkout https://github.com/src-company/tacit "$tmp"
  git -C "$tmp" checkout -q "$TACIT_COMMIT" -- dapp worker-relay/src/lib/evm-pool-keeper-prover.js LICENSE
  mkdir -p lib/tacit && cp -r "$tmp/dapp" "$tmp/worker-relay" "$tmp/LICENSE" lib/tacit/
  rm -rf "$tmp"
fi
# This fork's router has two box templates; teach Tacit's client where they are.
node client/patch-tacit.mjs
echo "lib/ ready"
