
const $ = (id) => document.getElementById(id);

let chart;
let candleSeries;
let rsiSeries;
let candles = [];
let socket = null;
let emaSeries = {};
let currentSymbol = "BTCUSDT";
let currentInterval = "15m";
let currentMarket = "futures";

function endpoint() {
  return currentMarket === "spot"
    ? "https://api.binance.com/api/v3/klines"
    : "https://fapi.binance.com/fapi/v1/klines";
}

function websocketURL() {
  const stream = `${currentSymbol.toLowerCase()}@kline_${currentInterval}`;
  return currentMarket === "spot"
    ? `wss://stream.binance.com:9443/ws/${stream}`
    : `wss://fstream.binance.com/ws/${stream}`;
}

function setStatus(message) {
  $("status").textContent = message;
}

function createChart() {
  const chartElement = $("chart");
  chartElement.innerHTML = "";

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
    rightPriceScale: {
      borderColor: "#374151"
    },
    timeScale: {
      borderColor: "#374151",
      timeVisible: true,
      secondsVisible: false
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

  const rsiElement = $("rsi");
  rsiElement.innerHTML = "";

  const rsiChart = LightweightCharts.createChart(rsiElement, {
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
    rightPriceScale: {
      scaleMargins: { top: 0.1, bottom: 0.1 }
    },
    timeScale: {
      visible: false
    }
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

  window.addEventListener("resize", () => {
    if (chart && chartElement.clientWidth) {
      chart.applyOptions({ width: chartElement.clientWidth });
    }

    if (rsiChart && rsiElement.clientWidth) {
      rsiChart.applyOptions({ width: rsiElement.clientWidth });
    }
  });
}

function calculateEMA(data, period) {
  if (data.length < period) return [];

  const multiplier = 2 / (period + 1);
  let previous = data.slice(0, period)
    .reduce((sum, candle) => sum + candle.close, 0) / period;

  const result = [];

  for (let i = period - 1; i < data.length; i++) {
    if (i === period - 1) {
      result.push({
        time: data[i].time,
        value: previous
      });
    } else {
      previous = (data[i].close - previous) * multiplier + previous;
      result.push({
        time: data[i].time,
        value: previous
      });
    }
  }

  return result;
}

function calculateRSI(data, period = 14) {
  if (data.length <= period) return [];

  let gains = 0;
  let losses = 0;

  for (let i = 1; i <= period; i++) {
    const difference = data[i].close - data[i - 1].close;
    gains += Math.max(difference, 0);
    losses += Math.max(-difference, 0);
  }

  let averageGain = gains / period;
  let averageLoss = losses / period;

  const result = [];

  for (let i = period; i < data.length; i++) {
    if (i > period) {
      const difference = data[i].close - data[i - 1].close;
      averageGain = (averageGain * (period - 1) + Math.max(difference, 0)) / period;
      averageLoss = (averageLoss * (period - 1) + Math.max(-difference, 0)) / period;
    }

    const rs = averageLoss === 0
      ? 100
      : averageGain / averageLoss;

    const rsi = averageLoss === 0
      ? 100
      : 100 - (100 / (1 + rs));

    result.push({
      time: data[i].time,
      value: rsi
    });
  }

  return result;
}

function refreshIndicators() {
  const rsiData = calculateRSI(candles);
  rsiSeries.setData(rsiData);

  for (const period of Object.keys(emaSeries)) {
    const series = emaSeries[period];
    series.setData(calculateEMA(candles, Number(period)));
  }
}

function addEMA(period) {
  if (emaSeries[period]) return;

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
      priceLineVisible: false,
      lastValueVisible: true
    }
  );

  emaSeries[period].setData(calculateEMA(candles, period));
}

function clearEMA() {
  for (const period of Object.keys(emaSeries)) {
    chart.removeSeries(emaSeries[period]);
  }

  emaSeries = {};
}

function updatePriceInfo(candle) {
  $("price").textContent = Number(candle.close).toFixed(4);
  $("pair").textContent = currentSymbol;

  $("ohlc").textContent =
    `O: ${candle.open}  H: ${candle.high}  L: ${candle.low}  C: ${candle.close}`;
}

async function loadChart() {
  currentSymbol = $("symbol").value.trim().toUpperCase();
  currentInterval = $("tf").value;
  currentMarket = $("market").value;

  if (!/^[A-Z0-9]{5,20}$/.test(currentSymbol)) {
    setStatus("Invalid symbol");
    return;
  }

  if (socket) {
    socket.close();
    socket = null;
  }

  clearEMA();

  setStatus("Loading market data...");
  $("loadBtn").disabled = true;

  try {
    const url =
      `${endpoint()}?symbol=${currentSymbol}&interval=${currentInterval}&limit=500`;

    const response = await fetch(url);

    if (!response.ok) {
      throw new Error("Binance API error. Check symbol or market.");
    }

    const data = await response.json();

    candles = data.map(item => ({
      time: Math.floor(item[0] / 1000),
      open: Number(item[1]),
      high: Number(item[2]),
      low: Number(item[3]),
      close: Number(item[4])
    }));

    createChart();
    candleSeries.setData(candles);
    refreshIndicators();

    if (candles.length) {
      updatePriceInfo(candles[candles.length - 1]);
      chart.timeScale().fitContent();
    }

    connectWebSocket();
    setStatus("Live data connected");
  } catch (error) {
    console.error(error);
    setStatus(error.message);
  } finally {
    $("loadBtn").disabled = false;
  }
}

function connectWebSocket() {
  if (socket) socket.close();

  socket = new WebSocket(websocketURL());

  socket.onopen = () => {
    setStatus("Live");
  };

  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    const kline = message.k;

    if (!kline) return;

    const candle = {
      time: Math.floor(kline.t / 1000),
      open: Number(kline.o),
      high: Number(kline.h),
      low: Number(kline.l),
      close: Number(kline.c)
    };

    const last = candles[candles.length - 1];

    if (last && last.time === candle.time) {
      candles[candles.length - 1] = candle;
    } else {
      candles.push(candle);
      if (candles.length > 1000) candles.shift();
    }

    candleSeries.update(candle);
    updatePriceInfo(candle);
    refreshIndicators();
  };

  socket.onerror = () => {
    setStatus("WebSocket error");
  };

  socket.onclose = () => {
    setStatus("Connection closed");
  };
}

$("loadBtn").addEventListener("click", loadChart);

$("symbol").addEventListener("keydown", (event) => {
  if (event.key === "Enter") loadChart();
});

document.querySelectorAll("[data-ema]").forEach(button => {
  button.addEventListener("click", () => {
    addEMA(Number(button.dataset.ema));
  });
});

$("clearEMA").addEventListener("click", clearEMA);

loadChart();
