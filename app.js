
const $ = id => document.getElementById(id);

let chart, candleSeries, rsiChart, rsiSeries;
let candles = [];
let socket = null;
let emaSeries = {};
let reconnectTimer = null;
let restTimer = null;
let reconnectAttempts = 0;
let generation = 0;

let currentSymbol = "BTCUSDT";
let currentInterval = "15m";
let currentMarket = "futures";

const MAX_CANDLES = 500;

function apiURL() {
  return currentMarket === "spot"
    ? "https://api.binance.com/api/v3/klines"
    : "https://fapi.binance.com/fapi/v1/klines";
}

function socketURL() {
  const stream = `${currentSymbol.toLowerCase()}@kline_${currentInterval}`;

  return currentMarket === "spot"
    ? `wss://stream.binance.com:9443/ws/${stream}`
    : `wss://fstream.binance.com/ws/${stream}`;
}

function setStatus(message) {
  $("status").textContent = message;
}

function createCharts() {
  if (chart) chart.remove();
  if (rsiChart) rsiChart.remove();

  const chartElement = $("chart");
  const rsiElement = $("rsi");

  chartElement.innerHTML = "";
  rsiElement.innerHTML = "";

  chart = LightweightCharts.createChart(chartElement, {
    width: chartElement.clientWidth,
    height: 420,
    layout: {
      background: { color: "#101827" },
      textColor: "#d1d5db"
    },
    grid: {
      vertLines: { color: "#263244" },
      horzLines: { color: "#263244" }
    },
    timeScale: {
      timeVisible: true,
      borderColor: "#374151"
    },
    rightPriceScale: {
      borderColor: "#374151"
    }
  });

  candleSeries = chart.addSeries(
    LightweightCharts.CandlestickSeries,
    {
      upColor: "#00c087",
      downColor: "#f6465d",
      borderUpColor: "#00c087",
      borderDownColor: "#f6465d",
      wickUpColor: "#00c087",
      wickDownColor: "#f6465d"
    }
  );

  rsiChart = LightweightCharts.createChart(rsiElement, {
    width: rsiElement.clientWidth,
    height: 160,
    layout: {
      background: { color: "#101827" },
      textColor: "#d1d5db"
    },
    grid: {
      vertLines: { color: "#263244" },
      horzLines: { color: "#263244" }
    },
    timeScale: { visible: false }
  });

  rsiSeries = rsiChart.addSeries(
    LightweightCharts.LineSeries,
    {
      color: "#b58cff",
      lineWidth: 2,
      priceLineVisible: false
    }
  );

  rsiSeries.createPriceLine({
    price: 70,
    color: "#f6465d",
    lineStyle: LightweightCharts.LineStyle.Dashed
  });

  rsiSeries.createPriceLine({
    price: 30,
    color: "#00c087",
    lineStyle: LightweightCharts.LineStyle.Dashed
  });

  window.onresize = () => {
    if (chart) {
      chart.applyOptions({ width: chartElement.clientWidth });
    }
    if (rsiChart) {
      rsiChart.applyOptions({ width: rsiElement.clientWidth });
    }
  };

  emaSeries = {};
}

function calculateEMA(data, period) {
  if (data.length < period) return [];

  const multiplier = 2 / (period + 1);
  let previous = data.slice(0, period)
    .reduce((sum, c) => sum + c.close, 0) / period;

  const result = [{
    time: data[period - 1].time,
    value: previous
  }];

  for (let i = period; i < data.length; i++) {
    previous =
      (data[i].close - previous) * multiplier + previous;

    result.push({
      time: data[i].time,
      value: previous
    });
  }

  return result;
}

function calculateRSI(data, period = 14) {
  if (data.length <= period) return [];

  let gain = 0;
  let loss = 0;

  for (let i = 1; i <= period; i++) {
    const difference = data[i].close - data[i - 1].close;
    gain += Math.max(difference, 0);
    loss += Math.max(-difference, 0);
  }

  let avgGain = gain / period;
  let avgLoss = loss / period;

  const result = [];

  for (let i = period; i < data.length; i++) {
    if (i > period) {
      const difference = data[i].close - data[i - 1].close;

      avgGain =
        (avgGain * (period - 1) + Math.max(difference, 0)) / period;

      avgLoss =
        (avgLoss * (period - 1) + Math.max(-difference, 0)) / period;
    }

    const value = avgLoss === 0
      ? 100
      : 100 - 100 / (1 + avgGain / avgLoss);

    result.push({
      time: data[i].time,
      value
    });
  }

  return result;
}

function refreshIndicators() {
  if (!rsiSeries) return;

  rsiSeries.setData(calculateRSI(candles));

  for (const period of Object.keys(emaSeries)) {
    emaSeries[period].setData(
      calculateEMA(candles, Number(period))
    );
  }
}

function addEMA(period) {
  if (emaSeries[period] || !chart) return;

  const colors = {
    20: "#f5c542",
    50: "#2196f3",
    200: "#ff7043"
  };

  emaSeries[period] = chart.addSeries(
    LightweightCharts.LineSeries,
    {
      color: colors[period],
      lineWidth: 2,
      priceLineVisible: false
    }
  );

  emaSeries[period].setData(
    calculateEMA(candles, period)
  );
}

function clearEMA() {
  if (!chart) return;

  Object.values(emaSeries).forEach(series => {
    chart.removeSeries(series);
  });

  emaSeries = {};
}

function updatePrice(candle) {
  $("pair").textContent = currentSymbol;
  $("price").textContent = candle.close.toFixed(6);

  $("ohlc").textContent =
    `O: ${candle.open} H: ${candle.high} L: ${candle.low} C: ${candle.close}`;
}

function stopConnections() {
  clearTimeout(reconnectTimer);
  clearInterval(restTimer);

  if (socket) {
    const oldSocket = socket;
    socket = null;
    oldSocket.onclose = null;
    oldSocket.onerror = null;
    oldSocket.onmessage = null;
    oldSocket.close();
  }
}

async function loadHistoricalData() {
  const url =
    `${apiURL()}?symbol=${currentSymbol}&interval=${currentInterval}&limit=${MAX_CANDLES}`;

  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Binance API error: ${response.status}`);
  }

  const data = await response.json();

  return data.map(item => ({
    time: Math.floor(item[0] / 1000),
    open: Number(item[1]),
    high: Number(item[2]),
    low: Number(item[3]),
    close: Number(item[4])
  }));
}

function updateCandle(candle) {
  const last = candles[candles.length - 1];

  if (last && last.time === candle.time) {
    candles[candles.length - 1] = candle;
  } else if (!last || candle.time > last.time) {
    candles.push(candle);

    if (candles.length > MAX_CANDLES) {
      candles.shift();
    }
  } else {
    return;
  }

  candleSeries.update(candle);
  updatePrice(candle);
  refreshIndicators();
}

async function backupPriceFetch(myGeneration) {
  try {
    const data = await loadHistoricalData();

    if (myGeneration !== generation || !data.length) return;

    const latest = data[data.length - 1];

    updateCandle(latest);
  } catch (error) {
    console.warn("Backup price fetch failed:", error);
  }
}

function startBackup(myGeneration) {
  clearInterval(restTimer);

  restTimer = setInterval(() => {
    if (myGeneration === generation) {
      backupPriceFetch(myGeneration);
    }
  }, 10000);
}

function connectWebSocket(myGeneration) {
  if (myGeneration !== generation) return;

  clearTimeout(reconnectTimer);

  setStatus("Connecting live data...");

  const newSocket = new WebSocket(socketURL());
  socket = newSocket;

  newSocket.onopen = () => {
    if (myGeneration !== generation) {
      newSocket.close();
      return;
    }

    reconnectAttempts = 0;
    setStatus("Live ●");
  };

  newSocket.onmessage = event => {
    if (myGeneration !== generation) return;

    try {
      const message = JSON.parse(event.data);
      const kline = message.k;

      if (!kline) return;

      updateCandle({
        time: Math.floor(kline.t / 1000),
        open: Number(kline.o),
        high: Number(kline.h),
        low: Number(kline.l),
        close: Number(kline.c)
      });
    } catch (error) {
      console.error("Live data error:", error);
    }
  };

  newSocket.onerror = () => {
    if (myGeneration === generation) {
      setStatus("Connection problem - retrying");
    }
  };

  newSocket.onclose = () => {
    if (myGeneration !== generation) return;

    setStatus("Disconnected - reconnecting...");

    reconnectAttempts++;

    const delay = Math.min(
      1000 * Math.pow(2, reconnectAttempts),
      30000
    );

    backupPriceFetch(myGeneration);

    reconnectTimer = setTimeout(() => {
      connectWebSocket(myGeneration);
    }, delay);
  };
}

async function loadChart() {
  const symbol = $("symbol").value.trim().toUpperCase();

  if (!/^[A-Z0-9]{5,20}$/.test(symbol)) {
    setStatus("Invalid symbol");
    return;
  }

  generation++;
  const myGeneration = generation;

  stopConnections();

  currentSymbol = symbol;
  currentInterval = $("tf").value;
  currentMarket = $("market").value;

  $("loadBtn").disabled = true;
  setStatus("Loading Binance data...");

  try {
    candles = await loadHistoricalData();

    if (myGeneration !== generation) return;

    createCharts();

    candleSeries.setData(candles);
    refreshIndicators();

    if (candles.length) {
      updatePrice(candles[candles.length - 1]);
      chart.timeScale().fitContent();
    }

    startBackup(myGeneration);
    connectWebSocket(myGeneration);

  } catch (error) {
    console.error(error);
    setStatus(error.message);
  } finally {
    $("loadBtn").disabled = false;
  }
}

$("loadBtn").addEventListener("click", loadChart);

$("symbol").addEventListener("keydown", event => {
  if (event.key === "Enter") loadChart();
});

document.querySelectorAll("[data-ema]").forEach(button => {
  button.addEventListener("click", () => {
    addEMA(Number(button.dataset.ema));
  });
});

$("clearEMA").addEventListener("click", clearEMA);

loadChart();
