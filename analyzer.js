import { ethers } from 'ethers';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { config } from './config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const POSTED_TXS_FILE = path.join(__dirname, 'posted_txs.json');

// USDT Contract on Binance Smart Chain
const USDT_CONTRACT_ADDRESS = '0x55d398326f99059fF775485246999027B3197955';
const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)');
const iface = new ethers.Interface([
  'event Transfer(address indexed from, address indexed to, uint256 value)'
]);

// Set of posted transaction hashes to prevent any duplicates
let postedTxsSet = new Set();
try {
  if (fs.existsSync(POSTED_TXS_FILE)) {
    const data = JSON.parse(fs.readFileSync(POSTED_TXS_FILE, 'utf-8'));
    postedTxsSet = new Set(data);
  }
} catch (err) {
  console.error('Error loading posted txs:', err);
}

function savePostedTxs() {
  try {
    // Keep max 5000 recent txs
    const arr = Array.from(postedTxsSet);
    if (arr.length > 5000) {
      arr.splice(0, arr.length - 5000);
      postedTxsSet = new Set(arr);
    }
    fs.writeFileSync(POSTED_TXS_FILE, JSON.stringify(arr, null, 2), 'utf-8');
  } catch (err) {
    console.error('Error saving posted txs:', err);
  }
}

/**
 * Mask wallet address: 0x8bc0...b689
 */
export function maskWalletAddress(address) {
  if (!address) return '0x0000...0000';
  const clean = address.toLowerCase();
  if (clean.length < 10) return clean;
  return `${clean.slice(0, 6)}...${clean.slice(-4)}`;
}

/**
 * Generate realistic masked username e.g. @mr**im, @cr**7, @al**7, @sh**ik
 */
const USERNAME_PREFIXES = [
  'mr', 'cr', 'al', 'md', 'ta', 'sh', 'fa', 'su', 'ka', 'ra',
  'sa', 'ro', 'ar', 'ha', 'em', 'za', 'na', 'sk', 'no', 'lu',
  'ki', 'pr', 'am', 'so', 'ri', 'me', 'ab', 'mo', 'da', 'vi'
];
const USERNAME_SUFFIXES = [
  'im', '7', '99', 'ik', 'ul', 'on', 'em', 'an', 'id', '01',
  'va', 'ky', 'ng', 'ro', 'ir', 'ad', 'ar', 'ur', 'er', 'el',
  '88', '21', '07', '10', '9', 'vip', 'pro', 'in', 'ex', 'op'
];

export function generateRealisticMaskedUsername() {
  const prefix = USERNAME_PREFIXES[Math.floor(Math.random() * USERNAME_PREFIXES.length)];
  const suffix = USERNAME_SUFFIXES[Math.floor(Math.random() * USERNAME_SUFFIXES.length)];
  return `@${prefix}***${suffix}`;
}

/**
 * Format timestamp into Date: 22 Oct 2026
 */
export function formatReceiptDate(timestampSec) {
  const d = timestampSec ? new Date(timestampSec * 1000) : new Date();
  const day = d.getUTCDate();
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const month = months[d.getUTCMonth()];
  const year = d.getUTCFullYear();
  return `${day} ${month} ${year}`;
}

export function formatDateTime(timestampSec) {
  const dateStr = formatReceiptDate(timestampSec);
  const d = timestampSec ? new Date(timestampSec * 1000) : new Date();
  const timeStr = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });
  return { dateStr, timeStr };
}

/**
 * Reliable BSC RPC Endpoints that support USDT eth_getLogs
 */
const BSC_RPC_URLS = [
  'https://bsc-rpc.publicnode.com',
  'https://binance.drpc.org',
  'https://1rpc.io/bnb'
];

function withTimeout(promise, ms = 6000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('RPC Request Timeout')), ms))
  ]);
}

/**
 * Get resilient provider with staticNetwork to prevent ethers detection loops
 */
async function getWorkingProvider() {
  for (const url of BSC_RPC_URLS) {
    try {
      const p = new ethers.JsonRpcProvider(url, 56, { staticNetwork: true });
      await withTimeout(p.getBlockNumber(), 3000);
      return p;
    } catch (e) {
      // try next working endpoint
    }
  }
  return new ethers.JsonRpcProvider(BSC_RPC_URLS[0], 56, { staticNetwork: true });
}

function formatExactUsdt(rawVal) {
  const str = ethers.formatUnits(rawVal, 18);
  return str.includes('.') ? str.replace(/\.?0+$/, '') : str;
}

async function fetchLogsWindow(provider, fromBlock, toBlock) {
  try {
    return await withTimeout(provider.getLogs({
      address: USDT_CONTRACT_ADDRESS,
      topics: [TRANSFER_TOPIC],
      fromBlock,
      toBlock
    }), 6000);
  } catch (err) {
    console.error('getLogs error on first provider, trying fallback endpoint:', err.message);
    for (let idx = 1; idx < BSC_RPC_URLS.length; idx++) {
      try {
        const fallbackProvider = new ethers.JsonRpcProvider(BSC_RPC_URLS[idx], 56, { staticNetwork: true });
        return await withTimeout(fallbackProvider.getLogs({
          address: USDT_CONTRACT_ADDRESS,
          topics: [TRANSFER_TOPIC],
          fromBlock,
          toBlock
        }), 6000);
      } catch (e) {
        // try next
      }
    }
    throw err;
  }
}

/**
 * Verify that a candidate log is a clean, direct BEP-20 USDT transfer() call
 * where BscScan From, To, and Amount match 100% with the Transfer event.
 */
async function verifyDirectTransfer(provider, item) {
  try {
    const [tx, receipt] = await Promise.all([
      withTimeout(provider.getTransaction(item.txHash), 5000),
      withTimeout(provider.getTransactionReceipt(item.txHash), 5000)
    ]);

    if (!tx || !receipt || receipt.status !== 1) return false;
    if (!tx.to || tx.to.toLowerCase() !== USDT_CONTRACT_ADDRESS.toLowerCase()) return false;
    if (!tx.data || !tx.data.toLowerCase().startsWith('0xa9059cbb')) return false;
    if (receipt.logs.length !== 1) return false;
    if (tx.from.toLowerCase() !== item.fromAddr.toLowerCase()) return false;

    return true;
  } catch (err) {
    return false;
  }
}

/**
 * Analyze BSC blockchain and fetch real confirmed direct USDT payouts
 * @param {number} count Number of payouts to return
 * @param {number} minUsdt Minimum payout amount
 * @param {number} maxUsdt Maximum payout amount
 */
export async function fetchRealBscUsdtPayouts(count = 2, minUsdt = 0.1, maxUsdt = 1.0) {
  let provider = await getWorkingProvider();
  let currentBlock;

  try {
    currentBlock = await withTimeout(provider.getBlockNumber(), 5000);
  } catch (err) {
    provider = new ethers.JsonRpcProvider(BSC_RPC_URLS[1], 56, { staticNetwork: true });
    currentBlock = await withTimeout(provider.getBlockNumber(), 5000);
  }

  // Scan up to two 10-block windows (~60s total) if needed to find clean direct transfers
  const windows = [
    [currentBlock - 9, currentBlock],
    [currentBlock - 19, currentBlock - 10]
  ];

  const verifiedResults = [];
  const nowTs = Math.floor(Date.now() / 1000);

  for (const [fromBlock, toBlock] of windows) {
    if (verifiedResults.length >= count) break;

    let logs = [];
    try {
      logs = await fetchLogsWindow(provider, fromBlock, toBlock);
    } catch (err) {
      console.error('All getLogs fallbacks failed:', err.message);
      continue;
    }

    // Count Transfer logs per txHash so multi-log swap transactions are skipped immediately
    const txLogCounts = new Map();
    for (const log of logs) {
      const h = log.transactionHash.toLowerCase();
      txLogCounts.set(h, (txLogCounts.get(h) || 0) + 1);
    }

    // Prioritize amounts closest to 0.1 USDT first, while allowing up to maxUsdt (1.0)
    const tier1 = []; // 0.10 - 0.25 USDT (Highest priority - around 0.1)
    const tier2 = []; // 0.25 - 0.50 USDT
    const tier3 = []; // 0.50 - 1.00 USDT
    const otherCandidates = []; // > 4 decimal places fallback

    for (const log of logs) {
      const txHash = log.transactionHash;
      const lowerHash = txHash.toLowerCase();

      if (postedTxsSet.has(lowerHash)) continue;
      if ((txLogCounts.get(lowerHash) || 0) !== 1) continue;

      try {
        const parsed = iface.parseLog(log);
        const rawVal = parsed.args[2];
        const exactAmount = formatExactUsdt(rawVal);
        const numAmount = parseFloat(exactAmount);

        if (numAmount >= minUsdt && numAmount <= maxUsdt) {
          const decPart = exactAmount.includes('.') ? exactAmount.split('.')[1] : '';
          const item = {
            log,
            numAmount,
            exactAmount,
            txHash,
            fromAddr: parsed.args[0],
            toAddr: parsed.args[1]
          };

          if (decPart.length <= 4) {
            if (numAmount <= 0.25) {
              tier1.push(item);
            } else if (numAmount <= 0.50) {
              tier2.push(item);
            } else {
              tier3.push(item);
            }
          } else if (decPart.length <= 6) {
            otherCandidates.push(item);
          }
        }
      } catch (err) {
        // Ignore individual parse errors
      }
    }

    // Shuffle within each tier for natural randomness, keeping 0.1 - 0.25 USDT first
    tier1.sort(() => 0.5 - Math.random());
    tier2.sort(() => 0.5 - Math.random());
    tier3.sort(() => 0.5 - Math.random());
    otherCandidates.sort((a, b) => a.numAmount - b.numAmount);
    const pool = [...tier1, ...tier2, ...tier3, ...otherCandidates];

    // Verify candidates in small batches against full tx & receipt
    for (let i = 0; i < pool.length && verifiedResults.length < count; i += 4) {
      const batch = pool.slice(i, i + 4);
      const checks = await Promise.all(batch.map(item => verifyDirectTransfer(provider, item)));

      for (let j = 0; j < batch.length && verifiedResults.length < count; j++) {
        if (!checks[j]) continue;
        const item = batch[j];
        const dateStr = formatReceiptDate(nowTs);

        verifiedResults.push({
          txHash: item.txHash,
          from: item.fromAddr,
          to: item.toAddr,
          maskedFrom: maskWalletAddress(item.fromAddr),
          maskedTo: maskWalletAddress(item.toAddr),
          amount: item.exactAmount,
          token: 'USDT',
          maskedUsername: generateRealisticMaskedUsername(),
          dateStr,
          timestamp: nowTs
        });

        postedTxsSet.add(item.txHash.toLowerCase());
      }
    }
  }

  if (verifiedResults.length > 0) {
    savePostedTxs();
  }

  return verifiedResults;
}
