// The router's two box templates, for Tacit's client library (see client/patch-tacit.mjs). useDeploymentTemplates
// registers them from deployments/<chainid>.json; checkBoxTemplates asks the router whether the client derives its
// receive boxes and call escrows where the router puts them.
import { parseAbi } from 'viem';
import { useBoxTemplates, receiveBoxAddress, callIntent, callEscrowAddress, RECEIVE_FEE_BPS } from '../lib/tacit/dapp/evm-pool-gateway.js';

const ROUTER_ABI = parseAbi([
  'struct Call { address target; uint256 value; address token; uint256 amount; bool push; bytes data; }',
  'struct CallIntent { Call[] calls; address[] outTokens; uint256[] minOuts; address to; address refund; uint64 deadline; uint256 nonce; }',
  'function receiveBoxImpl() view returns (address)',
  'function boxImpl() view returns (address)',
  'function receiveBoxOf(uint256 npk, uint16 feeBps) view returns (address)',
  'function callEscrowOf(CallIntent intent) view returns (address)',
]);

export function useDeploymentTemplates(dep) {
  if (!dep.receiveBoxImpl || !dep.boxImpl) throw new Error('deployment has no receiveBoxImpl/boxImpl: rerun the deploy script or add them');
  useBoxTemplates(dep.router, { receive: dep.receiveBoxImpl, other: dep.boxImpl });
}

// Throws unless the deployment's templates are the router's and both derivations match its views.
export async function checkBoxTemplates(pub, dep) {
  const read = (functionName, args = []) => pub.readContract({ address: dep.router, abi: ROUTER_ABI, functionName, args });
  const [receive, other] = await Promise.all([read('receiveBoxImpl'), read('boxImpl')]);
  if (receive.toLowerCase() !== dep.receiveBoxImpl.toLowerCase() || other.toLowerCase() !== dep.boxImpl.toLowerCase()) {
    throw new Error(`deployment box templates (${dep.receiveBoxImpl}, ${dep.boxImpl}) are not the router's (${receive}, ${other})`);
  }
  const npk = 12345n;
  const box = await read('receiveBoxOf', [npk, RECEIVE_FEE_BPS]);
  if (box !== receiveBoxAddress(npk, RECEIVE_FEE_BPS, dep.router)) throw new Error(`receive box: router ${box}, client ${receiveBoxAddress(npk, RECEIVE_FEE_BPS, dep.router)}`);
  const intent = callIntent({ calls: [{ target: dep.pool, data: '0x' }], refund: dep.pool, deadline: 1n });
  const escrow = await read('callEscrowOf', [intent]);
  if (escrow !== callEscrowAddress(intent, dep.router)) throw new Error(`call escrow: router ${escrow}, client ${callEscrowAddress(intent, dep.router)}`);
}
