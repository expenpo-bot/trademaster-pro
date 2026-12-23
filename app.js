
const API = {
  spot: "https://api.binance.com",
  futures: "https://fapi.binance.com"
};

let market = "futures";
let symbol = "BTCUSDT";
let interval = "15m";
let candleSeries;
let chart;
let rsiChart;
let rsiSeries;
let socket;
let candles = [];
let emaSeries = {};
let activeEma = new Set();
let activeRequest = 0;

const chartElement = document.getElementById("chart");
const rsiElement = document.getElementById("rsi");

function getApi() {
  return API[market];
}

function getStreamUrl() {
  const base = market === "spot"
    ? "wss://stream.binance.com:9443/ws/"
    : "wss://fstream.binance.com/ws/";

  return base + symbol.toLowerCase() + "@kline_" + interval;
}

function initCharts() {
  if (!window.LightweightCharts) {
    console.error("Lightweight Charts library missing");
    return;
  }

  chart = LightweightCharts.createChart(chartElement, {
    layout: {
      background: { color: "#151a23" },
      textColor: "#d1d4dc"
    },
    grid: {
      vertLines: { color: "#252d3a" },
      horzLines: { color: "#252d3a" }
    },
    rightPriceScale: {
      borderColor: "#354052"
    },
    timeScale: {
      borderColor: "#354052",
      timeVisible: true
    },
    crosshair: {
      mode: LightweightCharts.CrosshairMode.Normal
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
    layout: {
      background: { color: "#151a23" },
      textColor: "#8993a4"
    },
    grid: {
      vertLines: { color: "#252d3a" },
      horzLines: { color: "#252d3a" }
    },
    rightPriceScale: {
      borderColor: "#354052"
    },
    timeScale: {
      visible: false
    }
  });

  rsiSeries = rsiChart.addSeries(
    LightweightCharts.LineSeries,
    {
      color: "#a78bfa",
      lineWidth: 2,
      priceLineVisible: false
    }
  );

  new ResizeObserver(() => {
    chart.applyOptions({
      width: chartElement.clientWidth,
      height: chartElement.clientHeight
    });

    rsiChart.applyOptions({
      width: rsiElement.clientWidth,
      height: rsiElement.clientHeight
    });
  }).observe(chartElement);

  window.addEventListener("resize", () => {
    chart.applyOptions({ width: chartElement.clientWidth });
    rsiChart.applyOptions({ width: rsiElement.clientWidth });
  });
}

async function loadCandles() {
  const requestId = ++activeRequest;
  setStatus("Loading market data...");

  closeSocket();

  try {
    const url =
      `${getApi()}/api/v3/klines?symbol=${symbol}` +
      `&interval=${interval}&limit=500`;

    const endpoint = market === "spot"
      ? url
      : `${getApi()}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=500`;

    const response = await fetch(endpoint);

    if (!response.ok) {
      throw new Error("Invalid symbol or market unavailable");
    }

    const data = await response.json();

    if (requestId !== activeRequest) return;

    candles = data.map(item => ({
      time: Math.floor(item[0] / 1000),
      open: Number(item[1]),
      high: Number(item[2]),
      low: Number(item[3]),
      close: Number(item[4])
    }));

    candleSeries.setData(candles);

    chart.timeScale().fitContent();

    updateIndicators();
    updatePrice(candles[candles.length - 1].close);

    connectSocket();
    setStatus("Live connection ready");
  } catch (error) {
    if (requestId !== activeRequest) return;
    setStatus("Error: " + error.message);
    console.error(error);
  }
}

function connectSocket() {
  closeSocket();

  socket = new WebSocket(getStreamUrl());

  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    const k = message.k;

    if (!k) return;

    const candle = {
      time: Math.floor(k.t / 1000),
      open: Number(k.o),
      high: Number(k.h),
      low: Number(k.l),
      close: Number(k.c)
    };

    if (candles.length && candles[candles.length - 1].time === candle.time) {
      candles[candles.length - 1] = candle;
    } else {
      candles.push(candle);

      if (candles.length > 500) {
        candles.shift();
      }
    }

    candleSeries.update(candle);

    updatePrice(candle.close);
    updateIndicators();
  };

  socket.onopen = () => setStatus("Connected - Live");
  socket.onerror = () => setStatus("WebSocket connection error");
  socket.onclose = () => {
    setStatus("Disconnected");
  };
}

function closeSocket() {
  if (socket) {
    socket.onclose = null;
    socket.close();
    socket = null;
  }
}

function updatePrice(price) {
  const element = document.getElementById("price");

  if (element) {
    element.textContent = Number(price).toLocaleString(
      undefined,
      { maximumFractionDigits: 8 }
    );
  }

  const pair = document.getElementById("pair");
  if (pair) pair.textContent = symbol;
}

function setStatus(message) {
  const element = document.getElementById("status");

  if (element) {
    element.textContent = message;
  }
}

function calculateEMA(values, period) {
  const result = [];
  const multiplier = 2 / (period + 1);
  let previous;

  values.forEach((value, index) => {
    if (index === period - 1) {
      previous = values
        .slice(0, period)
        .reduce((a, b) => a + b, 0) / period;
    } else if (index >= period) {
      previous = (value - previous) * multiplier + previous;
    }

    if (index >= period - 1) {
      result.push(previous);
    }
  });

  return result;
}

function calculateRSI(values, period = 14) {
  const result = [];
  let gains = 0;
  let losses = 0;

  for (let i = 1; i <= period; i++) {
    const change = values[i] - values[i - 1];

    gains += Math.max(change, 0);
    losses += Math.max(-change, 0);
  }

  let avgGain = gains / period;
  let avgLoss = losses / period;

  result.push(avgLoss === 0
    ? 100
    : 100 - 100 / (1 + avgGain / avgLoss));

  for (let i = period + 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];

    avgGain = (avgGain * (period - 1) + Math.max(change, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-change, 0)) / period;

    const rsi = avgLoss === 0
      ? 100
      : 100 - 100 / (1 + avgGain / avgLoss);

    result.push(rsi);
  }

  return result;
}

function updateIndicators() {
  if (!candles.length) return;

  const closes = candles.map(c => c.close);

  [20, 50, 200].forEach(period => {
    if (!activeEma.has(period)) return;

    const values = calculateEMA(closes, period);
    const start = candles.length - values.length;

    const points = values.map((value, index) => ({
      time: candles[start + index].time,
      value
    }));

    if (!emaSeries[period]) {
      emaSeries[period] = chart.addSeries(
        LightweightCharts.LineSeries,
        {
          color: period === 20 ? "#f0b90b" :
                 period === 50 ? "#2196f3" : "#e879f9",
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: true
        }
      );
    }

    emaSeries[period].setData(points);
  });

  const rsiValues = calculateRSI(closes, 14);
  const start = candles.length - rsiValues.length;

  rsiSeries.setData(
    rsiValues.map((value, index) => ({
      time: candles[start + index].time,
      value
    }))
  );
}

function toggleEMA(period) {
  if (activeEma.has(period)) {
    activeEma.delete(period);

    if (emaSeries[period]) {
      chart.removeSeries(emaSeries[period]);
      delete emaSeries[period];
    }
  } else {
    activeEma.add(period);
  }

  updateIndicators();
}

function clearIndicators() {
  activeEma.clear();

  Object.values(emaSeries).forEach(series => {
    chart.removeSeries(series);
  });

  emaSeries = {};
  updateIndicators();
}

function changeMarket(value) {
  market = value;
  loadCandles();
}

function changeTimeframe(value) {
  interval = value;
  loadCandles();
}

function changeSymbol(value) {
  const cleaned = value.trim().toUpperCase();

  if (!/^[A-Z0-9]{5,20}$/.test(cleaned)) {
    setStatus("Please enter a valid symbol");
    return;
  }

  symbol = cleaned;
  loadCandles();
}

function bindControls() {
  const marketSelect = document.getElementById("market");
  const symbolInput = document.getElementById("symbol");
  const timeframeSelect = document.getElementById("timeframe");

  if (marketSelect) {
    marketSelect.addEventListener("change", e => {
      changeMarket(e.target.value);
    });
  }

  if (symbolInput) {
    symbolInput.value = symbol;

    symbolInput.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        changeSymbol(e.target.value);
      }
    });
  }

  if (timeframeSelect) {
    timeframeSelect.value = interval;

    timeframeSelect.addEventListener("change", e => {
      changeTimeframe(e.target.value);
    });
  }

  document.querySelectorAll("[data-ema]").forEach(button => {
    button.addEventListener("click", () => {
      toggleEMA(Number(button.dataset.ema));
    });
  });

  const clearButton = document.getElementById("clearIndicators");

  if (clearButton) {
    clearButton.addEventListener("click", clearIndicators);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  if (!chartElement || !rsiElement) {
    console.error("Chart containers are missing from index.html");
    return;
  }

  initCharts();
  bindControls();
  loadCandles();
});
