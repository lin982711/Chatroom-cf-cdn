class CDNManager {
  constructor() {
    this.cdnNodes = [];
    this.currentNodeIndex = 0;
    this.nodeHealth = new Map();
    this.nodeLatency = new Map();
    this.lastHealthCheck = 0;
    this.healthCheckInterval = 60000;
    this.fallbackEnabled = true;
    this.autoSelectEnabled = true;
    this.loadConfig();
  }

  loadConfig() {
    try {
      const config = localStorage.getItem('cdnConfig');
      if (config) {
        const parsed = JSON.parse(config);
        this.cdnNodes = parsed.nodes || [];
        this.currentNodeIndex = parsed.currentIndex || 0;
        this.fallbackEnabled = parsed.fallbackEnabled !== false;
        this.autoSelectEnabled = parsed.autoSelectEnabled !== false;
      }
    } catch (e) {
      console.log('加载CDN配置失败:', e);
    }

    if (this.cdnNodes.length === 0) {
      this.initDefaultNodes();
    }
  }

  initDefaultNodes() {
    const domain = window.location.hostname;
    this.cdnNodes = [
      {
        id: 'primary',
        name: '主节点',
        url: `https://${domain}`,
        priority: 1,
        enabled: true
      },
      {
        id: 'backup1',
        name: '备用节点1',
        url: `https://cdn1.${domain}`,
        priority: 2,
        enabled: false
      },
      {
        id: 'backup2',
        name: '备用节点2',
        url: `https://cdn2.${domain}`,
        priority: 3,
        enabled: false
      }
    ];

    this.cdnNodes.forEach(node => {
      this.nodeHealth.set(node.id, { status: 'unknown', lastCheck: 0 });
      this.nodeLatency.set(node.id, Infinity);
    });
  }

  saveConfig() {
    try {
      const config = {
        nodes: this.cdnNodes,
        currentIndex: this.currentNodeIndex,
        fallbackEnabled: this.fallbackEnabled,
        autoSelectEnabled: this.autoSelectEnabled
      };
      localStorage.setItem('cdnConfig', JSON.stringify(config));
    } catch (e) {
      console.log('保存CDN配置失败:', e);
    }
  }

  async checkNodeHealth(node) {
    if (!node.enabled) {
      return { status: 'disabled', latency: Infinity };
    }

    try {
      const startTime = performance.now();
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);

      const response = await fetch(`${node.url}/api/health`, {
        method: 'HEAD',
        signal: controller.signal,
        cache: 'no-store'
      });

      clearTimeout(timeoutId);
      const latency = performance.now() - startTime;

      const health = {
        status: response.ok ? 'healthy' : 'unhealthy',
        latency: latency,
        timestamp: Date.now()
      };

      this.nodeHealth.set(node.id, health);
      this.nodeLatency.set(node.id, latency);

      return health;
    } catch (e) {
      const health = {
        status: 'unhealthy',
        latency: Infinity,
        error: e.message,
        timestamp: Date.now()
      };

      this.nodeHealth.set(node.id, health);
      this.nodeLatency.set(node.id, Infinity);

      return health;
    }
  }

  async checkAllNodes() {
    const checks = this.cdnNodes.map(node => this.checkNodeHealth(node));
    const results = await Promise.allSettled(checks);
    
    this.lastHealthCheck = Date.now();
    return results;
  }

  async selectBestNode() {
    if (!this.autoSelectEnabled) {
      return this.cdnNodes[this.currentNodeIndex];
    }

    const healthyNodes = this.cdnNodes.filter(node => {
      const health = this.nodeHealth.get(node.id);
      return node.enabled && health && health.status === 'healthy';
    });

    if (healthyNodes.length === 0) {
      return this.cdnNodes[0];
    }

    const sortedNodes = healthyNodes.sort((a, b) => {
      const latencyA = this.nodeLatency.get(a.id) || Infinity;
      const latencyB = this.nodeLatency.get(b.id) || Infinity;
      return latencyA - latencyB;
    });

    return sortedNodes[0];
  }

  getCurrentNode() {
    return this.cdnNodes[this.currentNodeIndex];
  }

  async getOptimalUrl(originalUrl) {
    if (!originalUrl || originalUrl.startsWith('data:')) {
      return originalUrl;
    }

    try {
      const url = new URL(originalUrl, window.location.origin);
      
      if (url.origin !== window.location.origin) {
        return originalUrl;
      }

      const currentNode = this.getCurrentNode();
      
      if (currentNode && currentNode.url !== window.location.origin) {
        url.hostname = new URL(currentNode.url).hostname;
      }

      return url.toString();
    } catch (e) {
      return originalUrl;
    }
  }

  async fetchWithFallback(url, options = {}) {
    let lastError;
    const triedNodes = new Set();

    for (let i = 0; i < this.cdnNodes.length; i++) {
      const node = this.cdnNodes[i];
      
      if (!node.enabled || triedNodes.has(node.id)) {
        continue;
      }

      triedNodes.add(node.id);

      try {
        const optimizedUrl = this.replaceUrlDomain(url, node.url);
        const response = await fetch(optimizedUrl, {
          ...options,
          signal: options.signal || AbortSignal.timeout(10000)
        });

        if (response.ok) {
          this.currentNodeIndex = i;
          return response;
        }
      } catch (e) {
        lastError = e;
        console.log(`节点 ${node.name} 请求失败:`, e.message);
      }
    }

    throw lastError || new Error('所有CDN节点都不可用');
  }

  replaceUrlDomain(url, cdnUrl) {
    try {
      const urlObj = new URL(url, window.location.origin);
      const cdnUrlObj = new URL(cdnUrl);
      urlObj.hostname = cdnUrlObj.hostname;
      urlObj.protocol = cdnUrlObj.protocol;
      return urlObj.toString();
    } catch (e) {
      return url;
    }
  }

  async switchToNextNode() {
    const startIndex = this.currentNodeIndex;
    
    for (let i = 1; i < this.cdnNodes.length; i++) {
      const nextIndex = (startIndex + i) % this.cdnNodes.length;
      const node = this.cdnNodes[nextIndex];
      
      if (node.enabled) {
        const health = await this.checkNodeHealth(node);
        
        if (health.status === 'healthy') {
          this.currentNodeIndex = nextIndex;
          this.saveConfig();
          console.log(`切换到节点: ${node.name}`);
          return node;
        }
      }
    }

    throw new Error('没有可用的健康节点');
  }

  addNode(node) {
    const newNode = {
      id: `custom_${Date.now()}`,
      name: node.name || '自定义节点',
      url: node.url,
      priority: node.priority || 99,
      enabled: true
    };

    this.cdnNodes.push(newNode);
    this.nodeHealth.set(newNode.id, { status: 'unknown', lastCheck: 0 });
    this.nodeLatency.set(newNode.id, Infinity);
    this.saveConfig();
    
    return newNode;
  }

  removeNode(nodeId) {
    const index = this.cdnNodes.findIndex(n => n.id === nodeId);
    if (index > -1) {
      this.cdnNodes.splice(index, 1);
      this.nodeHealth.delete(nodeId);
      this.nodeLatency.delete(nodeId);
      
      if (this.currentNodeIndex >= this.cdnNodes.length) {
        this.currentNodeIndex = 0;
      }
      
      this.saveConfig();
    }
  }

  enableNode(nodeId) {
    const node = this.cdnNodes.find(n => n.id === nodeId);
    if (node) {
      node.enabled = true;
      this.saveConfig();
    }
  }

  disableNode(nodeId) {
    const node = this.cdnNodes.find(n => n.id === nodeId);
    if (node) {
      node.enabled = false;
      this.saveConfig();
    }
  }

  setManualNode(nodeId) {
    const index = this.cdnNodes.findIndex(n => n.id === nodeId);
    if (index > -1) {
      this.currentNodeIndex = index;
      this.autoSelectEnabled = false;
      this.saveConfig();
    }
  }

  enableAutoSelect() {
    this.autoSelectEnabled = true;
    this.saveConfig();
  }

  enableFallback() {
    this.fallbackEnabled = true;
    this.saveConfig();
  }

  disableFallback() {
    this.fallbackEnabled = false;
    this.saveConfig();
  }

  getStatus() {
    return {
      currentNode: this.getCurrentNode(),
      nodes: this.cdnNodes.map(node => ({
        ...node,
        health: this.nodeHealth.get(node.id),
        latency: this.nodeLatency.get(node.id)
      })),
      autoSelectEnabled: this.autoSelectEnabled,
      fallbackEnabled: this.fallbackEnabled,
      lastHealthCheck: this.lastHealthCheck
    };
  }

  getStats() {
    const totalNodes = this.cdnNodes.length;
    const enabledNodes = this.cdnNodes.filter(n => n.enabled).length;
    const healthyNodes = Array.from(this.nodeHealth.values())
      .filter(h => h.status === 'healthy').length;

    return {
      totalNodes,
      enabledNodes,
      healthyNodes,
      currentNode: this.getCurrentNode()?.name,
      autoSelectEnabled: this.autoSelectEnabled,
      fallbackEnabled: this.fallbackEnabled
    };
  }

  async init() {
    await this.checkAllNodes();
    
    if (this.autoSelectEnabled) {
      const bestNode = await this.selectBestNode();
      const index = this.cdnNodes.findIndex(n => n.id === bestNode.id);
      if (index > -1) {
        this.currentNodeIndex = index;
      }
    }

    setInterval(() => {
      this.checkAllNodes();
    }, this.healthCheckInterval);
  }
}

if (typeof window !== 'undefined') {
  window.CDNManager = CDNManager;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = CDNManager;
}
