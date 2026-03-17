class VideoOptimizer {
  constructor() {
    this.cache = new Map();
    this.preloadQueue = [];
    this.isPreloading = false;
    this.networkQuality = 'good';
    this.ispType = 'unknown';
    this.cdnEndpoints = [];
    this.currentCdnIndex = 0;
    this.videoCache = new Map();
    this.maxCacheSize = 100 * 1024 * 1024;
    this.currentCacheSize = 0;
    this.bandwidthHistory = [];
    this.lastBandwidthTest = 0;
    this.preloadThreshold = 3;
    this.loadedVideos = new Set();
  }

  async init() {
    await this.detectISP();
    await this.setupCDNEndpoints();
    await this.startBandwidthMonitoring();
    this.loadCacheFromStorage();
  }

  async detectISP() {
    try {
      const response = await fetch('https://api.ipify.org?format=json', { 
        signal: AbortSignal.timeout(3000) 
      });
      const data = await response.json();
      
      if (data.ip) {
        console.log('检测到IP地址:', data.ip);
        this.ispType = 'unknown';
      }
    } catch (e) {
      console.log('ISP检测失败，使用默认设置');
    }
  }

  async setupCDNEndpoints() {
    const domain = window.location.hostname;
    
    this.cdnEndpoints = [
      `https://${domain}`,
      `https://cdn1.${domain}`,
      `https://cdn2.${domain}`
    ];

    const ispSpecific = {
      'mobile': ['https://cmcc.cdn.example.com', 'https://cdn.mobile.example.com'],
      'unicom': ['https://unicom.cdn.example.com', 'https://cdn.unicom.example.com'],
      'telecom': ['https://telecom.cdn.example.com', 'https://cdn.telecom.example.com']
    };

    if (ispSpecific[this.ispType]) {
      this.cdnEndpoints.unshift(...ispSpecific[this.ispType]);
    }
  }

  async startBandwidthMonitoring() {
    setInterval(() => {
      this.testBandwidth();
    }, 60000);
    
    await this.testBandwidth();
  }

  async testBandwidth() {
    try {
      const startTime = Date.now();
      const testUrl = '/api/health?t=' + Date.now();
      
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);
      
      const response = await fetch(testUrl, { 
        cache: 'no-store',
        signal: controller.signal
      });
      
      clearTimeout(timeoutId);
      
      if (!response.ok) {
        throw new Error('HTTP ' + response.status);
      }
      
      const endTime = Date.now();
      const duration = (endTime - startTime) / 1000;
      
      if (duration < 0.5) {
        this.networkQuality = 'excellent';
      } else if (duration < 1.0) {
        this.networkQuality = 'good';
      } else if (duration < 2.0) {
        this.networkQuality = 'medium';
      } else {
        this.networkQuality = 'poor';
      }

      this.bandwidthHistory.push({
        quality: this.networkQuality,
        timestamp: Date.now(),
        duration
      });

      if (this.bandwidthHistory.length > 10) {
        this.bandwidthHistory.shift();
      }
    } catch (e) {
      console.log('带宽测试失败，使用默认质量:', e.message);
      this.networkQuality = 'medium';
    }
  }

  getOptimizedUrl(originalUrl, size = 'auto') {
    if (!originalUrl || originalUrl.startsWith('data:')) {
      return originalUrl;
    }

    const url = new URL(originalUrl, window.location.origin);
    
    const qualityMap = {
      'excellent': '1080p',
      'good': '720p',
      'medium': '480p',
      'poor': '360p'
    };

    if (size === 'auto') {
      url.searchParams.set('quality', qualityMap[this.networkQuality]);
    } else {
      url.searchParams.set('quality', size);
    }

    url.searchParams.set('isp', this.ispType);
    url.searchParams.set('t', Date.now());

    return url.toString();
  }

  async getOptimizedUrlWithParser(originalUrl, size = 'auto') {
    if (!originalUrl || originalUrl.startsWith('data:')) {
      return originalUrl;
    }

    try {
      const url = new URL(originalUrl, window.location.origin);
      
      const qualityMap = {
        'excellent': '1080p',
        'good': '720p',
        'medium': '480p',
        'poor': '360p'
      };

      if (size === 'auto') {
        url.searchParams.set('quality', qualityMap[this.networkQuality]);
      } else {
        url.searchParams.set('quality', size);
      }

      url.searchParams.set('isp', this.ispType);
      url.searchParams.set('t', Date.now());

      return url.toString();
    } catch (e) {
      console.error('URL解析失败:', e);
      return originalUrl;
    }
  }

  async preloadVideo(videoUrl, videoId) {
    if (this.loadedVideos.has(videoId) || this.videoCache.has(videoUrl)) {
      return;
    }

    if (this.preloadQueue.length >= this.preloadThreshold) {
      return;
    }

    this.preloadQueue.push({ url: videoUrl, id: videoId });
    
    if (!this.isPreloading) {
      this.processPreloadQueue();
    }
  }

  async processPreloadQueue() {
    if (this.preloadQueue.length === 0) {
      this.isPreloading = false;
      return;
    }

    this.isPreloading = true;
    const { url, id } = this.preloadQueue.shift();

    try {
      const optimizedUrl = this.getOptimizedUrl(url);
      const response = await fetch(optimizedUrl, { 
        signal: AbortSignal.timeout(10000),
        cache: 'force-cache'
      });

      if (response.ok) {
        const blob = await response.blob();
        
        if (this.currentCacheSize + blob.size <= this.maxCacheSize) {
          this.videoCache.set(url, {
            blob,
            timestamp: Date.now(),
            id
          });
          this.currentCacheSize += blob.size;
          this.loadedVideos.add(id);
          this.saveCacheToStorage();
        }
      }
    } catch (e) {
      console.log('预加载失败:', e.message);
    }

    setTimeout(() => this.processPreloadQueue(), 100);
  }

  getCachedVideo(url) {
    const cached = this.videoCache.get(url);
    if (cached) {
      cached.timestamp = Date.now();
      return cached.blob;
    }
    return null;
  }

  clearCache() {
    this.videoCache.clear();
    this.currentCacheSize = 0;
    this.loadedVideos.clear();
    localStorage.removeItem('videoOptimizerCache');
  }

  saveCacheToStorage() {
    try {
      const cacheData = Array.from(this.videoCache.entries())
        .filter(([_, data]) => data.blob.size < 5 * 1024 * 1024)
        .map(([url, data]) => [url, {
          size: data.blob.size,
          timestamp: data.timestamp,
          id: data.id
        }]);
      
      localStorage.setItem('videoOptimizerCache', JSON.stringify(cacheData));
    } catch (e) {
      console.log('缓存保存失败:', e.message);
    }
  }

  loadCacheFromStorage() {
    try {
      const cached = localStorage.getItem('videoOptimizerCache');
      if (cached) {
        const data = JSON.parse(cached);
        this.currentCacheSize = data.reduce((sum, [_, info]) => sum + info.size, 0);
      }
    } catch (e) {
      console.log('缓存加载失败:', e.message);
    }
  }

  async getVideoWithRetry(url, maxRetries = 3) {
    let lastError;
    
    for (let i = 0; i < maxRetries; i++) {
      try {
        const optimizedUrl = this.getOptimizedUrl(url);
        
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);
        
        const response = await fetch(optimizedUrl, {
          signal: controller.signal,
          cache: 'force-cache'
        });
        
        clearTimeout(timeoutId);
        
        if (response.ok) {
          return response;
        }
        
        throw new Error(`HTTP ${response.status}`);
      } catch (e) {
        lastError = e;
        
        if (i < maxRetries - 1) {
          await new Promise(resolve => setTimeout(resolve, 1000 * (i + 1)));
        }
      }
    }
    
    throw lastError;
  }

  getNetworkQuality() {
    return this.networkQuality;
  }

  getISPType() {
    return this.ispType;
  }

  getCacheStats() {
    return {
      size: this.currentCacheSize,
      maxSize: this.maxCacheSize,
      count: this.videoCache.size,
      usage: ((this.currentCacheSize / this.maxCacheSize) * 100).toFixed(2) + '%'
    };
  }

  optimizeHlsConfig(hlsInstance) {
    const isSafari = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
    
    const config = {
      maxBufferLength: 15,
      maxMaxBufferLength: 30,
      maxBufferSize: 30 * 1000 * 1000,
      maxBufferHole: 0.3,
      lowLatencyMode: true,
      backBufferLength: 60,
      enableWorker: !isIOS,
      enableSoftwareAES: false,
      maxLoadingDelay: 4,
      maxLoadingRetries: 2,
      manifestLoadingTimeOut: 10000,
      manifestLoadingMaxRetry: 2,
      levelLoadingTimeOut: 10000,
      levelLoadingMaxRetry: 2,
      fragLoadingTimeOut: 10000,
      fragLoadingMaxRetry: 2,
      startLevel: -1,
      testBandwidth: true,
      fastSwitching: true,
      maxFragLookUpTolerance: 0.25,
      liveSyncDuration: 2,
      liveMaxLatencyDuration: 5,
      liveDurationInfinity: true
    };

    const qualityConfigs = {
      'excellent': { maxBufferLength: 30, maxMaxBufferLength: 60 },
      'good': { maxBufferLength: 20, maxMaxBufferLength: 45 },
      'medium': { maxBufferLength: 15, maxMaxBufferLength: 30 },
      'poor': { maxBufferLength: 10, maxMaxBufferLength: 20 }
    };

    const qualityConfig = qualityConfigs[this.networkQuality] || qualityConfigs['good'];
    Object.assign(config, qualityConfig);

    if (isSafari || isIOS) {
      console.log('Safari/iOS设备，使用优化配置');
      config.maxBufferLength = 10;
      config.maxMaxBufferLength = 20;
      config.maxBufferSize = 20 * 1000 * 1000;
      config.maxBufferHole = 0.2;
      config.lowLatencyMode = true;
      config.backBufferLength = 45;
      config.enableWorker = false;
      config.enableSoftwareAES = false;
      config.maxFragLookUpTolerance = 0.2;
      config.liveSyncDuration = 3;
      config.liveMaxLatencyDuration = 10;
    }
    
    if (this.ispType !== 'other') {
      config.xhrSetup = (xhr, url) => {
        const optimizedUrl = this.getOptimizedUrl(url);
        xhr.open('GET', optimizedUrl, true);
      };
    }

    return config;
  }

  getOptimalBitrate() {
    const bitrateMap = {
      'excellent': 5000000,
      'good': 2500000,
      'medium': 1000000,
      'poor': 500000
    };

    return bitrateMap[this.networkQuality] || bitrateMap['good'];
  }

  async preloadNextVideos(currentVideoId, allVideos, count = 2) {
    const currentIndex = allVideos.findIndex(v => v.id === currentVideoId);
    if (currentIndex === -1) return;

    for (let i = 1; i <= count; i++) {
      const nextIndex = currentIndex + i;
      if (nextIndex < allVideos.length) {
        const nextVideo = allVideos[nextIndex];
        const videoUrl = nextVideo.hls_playlist || nextVideo.url;
        if (videoUrl) {
          await this.preloadVideo(videoUrl, nextVideo.id);
        }
      }
    }
  }

  getOptimizationReport() {
    return {
      networkQuality: this.networkQuality,
      ispType: this.ispType,
      cacheStats: this.getCacheStats(),
      bandwidthHistory: this.bandwidthHistory.slice(-5),
      cdnEndpoints: this.cdnEndpoints,
      preloadQueue: this.preloadQueue.length
    };
  }
}

if (typeof window !== 'undefined') {
  window.VideoOptimizer = VideoOptimizer;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = VideoOptimizer;
}
