var __defProp = Object.defineProperty;
var __export = (target, all2) => {
  for (var name in all2)
    __defProp(target, name, { get: all2[name], enumerable: true });
};

// src/aoa.js
var SAMSUNG = 1256;
var KBD = 1;
var REL = 4;
var CONS = 5;
var GET_PROTOCOL = 51;
var REGISTER_HID = 54;
var UNREGISTER_HID = 55;
var SET_HID_REPORT_DESC = 56;
var SEND_HID_EVENT = 57;
var hex = (s) => new Uint8Array(s.match(/../g).map((b) => parseInt(b, 16)));
var KBD_DESC = hex(
  "05010906a101050719e029e71500250175019508810295017508810395057501050819012905910295017503910395067508150025650507190029658100c0"
);
var REL_DESC = hex(
  "05010902a1010901a1000509190129031500250195037501810295017505810305010930093109381581257f750895038106c0c0"
);
var CONS_DESC = hex("050c0901a101150026ff0319002aff03751095018100c0");
var CONSUMER = { back: 548, home: 547, recents: 418 };
var MOD = { ctrl: 1, shift: 2, alt: 4, meta: 8 };
var KEYS = { enter: 40, esc: 41, backspace: 42, tab: 43, space: 44, right: 79, left: 80, down: 81, up: 82 };
var GAIN = 2.0414;
var STEP = 4;
var PAUSE = 12;
var within = (ms, p, msg) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(msg)), ms))]);
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function keyCode(k) {
  if (KEYS[k]) return KEYS[k];
  if (/^[a-z]$/.test(k)) return 4 + k.charCodeAt(0) - 97;
  if (/^[1-9]$/.test(k)) return 30 + Number(k) - 1;
  if (k === "0") return 39;
  throw new Error("unknown key " + k);
}
var Pad = class {
  constructor(log) {
    this.log = log;
    this.dev = null;
    this.serial = null;
    this.quietUntil = 0;
    this.chain = Promise.resolve();
    this.timer = null;
  }
  // ---- connection ---------------------------------------------------------------------------
  async attach(dev2) {
    this.dev = dev2;
    this.serial = dev2.serialNumber;
    if (!dev2.opened) await within(5e3, dev2.open(), "the tablet didn't answer (opening USB)");
    const v = await within(
      5e3,
      dev2.controlTransferIn({ requestType: "vendor", recipient: "device", request: GET_PROTOCOL, value: 0, index: 0 }, 2),
      "the tablet didn't answer (USB keyboard check)"
    );
    const version = v.data.getUint16(0, true);
    if (version < 2) throw new Error(`tablet speaks AOA ${version}: HID needs version 2`);
    for (const [id, desc] of [[KBD, KBD_DESC], [REL, REL_DESC], [CONS, CONS_DESC]]) {
      await this.ctl(UNREGISTER_HID, id).catch(() => {
      });
      await this.ctl(REGISTER_HID, id, desc.length);
      await this.ctl(SET_HID_REPORT_DESC, id, 0, desc);
    }
    await sleep(1e3);
    this.log(`USB keyboard and mouse connected (AOA ${version})`);
  }
  ctl(request, value, index = 0, data = new Uint8Array(0)) {
    return within(
      5e3,
      this.dev.controlTransferOut({ requestType: "vendor", recipient: "device", request, value, index }, data),
      "the tablet didn't answer (USB keyboard)"
    );
  }
  // The same tablet (same serial number) among the devices this page may use.
  async find() {
    const devs = await navigator.usb.getDevices();
    return devs.find((d) => d.vendorId === SAMSUNG && (!this.serial || d.serialNumber === this.serial));
  }
  // Wait for the tablet and register the keyboard again (after it re-enumerates).
  async connect({ replugAfter = 3e4, onReplug } = {}) {
    const t0 = Date.now();
    let told = false;
    for (; ; ) {
      try {
        const d = await this.find();
        if (!d) throw new Error("not on USB");
        await this.attach(d);
        return;
      } catch (e) {
        this.log(`waiting for the tablet: ${e.message || e}`);
        if (/didn't answer/.test(e.message)) {
          try {
            await this.dev?.close();
          } catch {
          }
        }
        if (Date.now() - t0 > replugAfter && !told) {
          told = true;
          onReplug?.();
        }
        await sleep(4e3);
      }
    }
  }
  async reconnect(opts) {
    try {
      for (const id of [KBD, REL, CONS]) await this.ctl(UNREGISTER_HID, id);
    } catch {
    }
    try {
      await this.dev.close();
    } catch {
    }
    await this.connect(opts);
  }
  // Run fn() alone on the USB line; on a USB error reconnect once and retry.
  do(fn) {
    const run = async () => {
      try {
        return await fn();
      } catch (e) {
        this.log(`USB hiccup: ${e.message} - reconnecting`);
        await sleep(1e3);
        await this.connect();
        return await fn();
      }
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {
    });
    return p;
  }
  send(id, bytes) {
    return this.ctl(SEND_HID_EVENT, id, 0, new Uint8Array(bytes));
  }
  // ---- keep-awake: a lone Ctrl tap every 8 s (never Shift: it switches the keyboard layout) ----
  startKeepAwake() {
    this.stopKeepAwake();
    this.timer = setInterval(() => {
      if (Date.now() < this.quietUntil || !this.dev) return;
      this.do(() => this.wake()).catch((e) => this.log("keep-awake failed: " + e.message));
    }, 8e3);
  }
  stopKeepAwake() {
    clearInterval(this.timer);
    this.timer = null;
  }
  quiet(ms) {
    this.quietUntil = Date.now() + ms;
  }
  async wake() {
    await this.send(KBD, [1, 0, 0, 0, 0, 0, 0, 0]);
    await sleep(30);
    await this.send(KBD, [0, 0, 0, 0, 0, 0, 0, 0]);
  }
  // ---- input --------------------------------------------------------------------------------
  async rel(btn, dx, dy, wheel = 0) {
    await this.send(REL, [btn, dx & 255, dy & 255, wheel & 255]);
  }
  // Exact pointer position: slam into the top-left corner, then one axis at a time at a steady
  // speed so Android's pointer acceleration stays at a constant gain.
  goto(x, y) {
    return this.do(async () => {
      for (let i = 0; i < 40; i++) {
        await this.rel(0, -127, -127);
        await sleep(5);
      }
      await sleep(200);
      for (const [axis, total] of [[0, x], [1, y]]) {
        let n = Math.round(total / GAIN);
        while (n > 0) {
          const d = Math.min(STEP, n);
          n -= d;
          await this.rel(0, axis === 0 ? d : 0, axis === 1 ? d : 0);
          await sleep(PAUSE);
        }
      }
    }).then(() => sleep(300));
  }
  async click(xy, { times = 1, gap = 500 } = {}) {
    if (xy) await this.goto(...xy);
    for (let i = 0; i < times; i++) {
      await this.do(async () => {
        await this.rel(1, 0, 0);
        await sleep(60);
        await this.rel(0, 0, 0);
      });
      await sleep(gap);
    }
  }
  async wheel(xy, clicks) {
    await this.goto(...xy);
    for (let i = 0; i < Math.abs(clicks); i++) {
      await this.do(() => this.rel(0, 0, 0, clicks > 0 ? 1 : -1));
      await sleep(60);
    }
    await sleep(800);
  }
  async keys(...names) {
    for (const n of names) {
      await this.do(async () => {
        if (CONSUMER[n]) {
          const u = CONSUMER[n];
          await this.send(CONS, [u & 255, u >> 8]);
          await sleep(50);
          await this.send(CONS, [0, 0]);
          await sleep(50);
          return;
        }
        const parts = n.split("+"), k = parts.pop();
        const m = parts.reduce((a, p) => a | MOD[p], 0);
        await this.send(KBD, [m, 0, keyCode(k), 0, 0, 0, 0, 0]);
        await sleep(30);
        await this.send(KBD, [0, 0, 0, 0, 0, 0, 0, 0]);
        await sleep(30);
      });
      await sleep(400);
    }
  }
  async release() {
    this.stopKeepAwake();
    try {
      for (const id of [KBD, REL, CONS]) await this.ctl(UNREGISTER_HID, id);
    } catch {
    }
  }
};

// node_modules/@yume-chan/async/esm/promise-resolver.js
var PromiseResolver = class {
  #promise;
  get promise() {
    return this.#promise;
  }
  #resolve;
  #reject;
  #state = "running";
  get state() {
    return this.#state;
  }
  constructor() {
    this.#promise = new Promise((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
  }
  resolve = (value) => {
    this.#resolve(value);
    this.#state = "resolved";
  };
  reject = (reason) => {
    this.#reject(reason);
    this.#state = "rejected";
  };
};

// node_modules/@yume-chan/async/esm/async-operation-manager.js
var AsyncOperationManager = class {
  nextId;
  pendingResolvers = /* @__PURE__ */ new Map();
  constructor(startId = 0) {
    this.nextId = startId;
  }
  add() {
    const id = this.nextId++;
    const resolver = new PromiseResolver();
    this.pendingResolvers.set(id, resolver);
    return [id, resolver.promise];
  }
  getResolver(id) {
    if (!this.pendingResolvers.has(id)) {
      return null;
    }
    const resolver = this.pendingResolvers.get(id);
    this.pendingResolvers.delete(id);
    return resolver;
  }
  resolve(id, result) {
    const resolver = this.getResolver(id);
    if (resolver !== null) {
      resolver.resolve(result);
      return true;
    }
    return false;
  }
  reject(id, reason) {
    const resolver = this.getResolver(id);
    if (resolver !== null) {
      resolver.reject(reason);
      return true;
    }
    return false;
  }
};

// node_modules/@yume-chan/async/esm/delay.js
function delay(time) {
  return new Promise((resolve) => {
    globalThis.setTimeout(() => resolve(), time);
  });
}

// node_modules/@yume-chan/async/esm/maybe-promise.js
function isPromiseLike(value) {
  return typeof value === "object" && value !== null && "then" in value;
}

// node_modules/@yume-chan/struct/esm/bipedal.js
function advance(iterator, next) {
  while (true) {
    const { done, value } = iterator.next(next);
    if (done) {
      return value;
    }
    if (isPromiseLike(value)) {
      return value.then((value2) => advance(iterator, { resolved: value2 }), (error) => advance(iterator, { error }));
    }
    next = value;
  }
}
// @__NO_SIDE_EFFECTS__
function bipedal(fn, bindThis) {
  function result(...args) {
    const iterator = fn.call(this, function* (value) {
      if (isPromiseLike(value)) {
        const result2 = yield value;
        if ("resolved" in result2) {
          return result2.resolved;
        } else {
          throw result2.error;
        }
      }
      return value;
    }, ...args);
    return advance(iterator, void 0);
  }
  if (bindThis) {
    return result.bind(bindThis);
  } else {
    return result;
  }
}

// node_modules/@yume-chan/struct/esm/field/serialize.js
function defaultFieldSerializer(serializer) {
  return (source, context) => {
    if ("buffer" in context) {
      const buffer2 = serializer(source, context);
      context.buffer.set(buffer2, context.index);
      return buffer2.length;
    } else {
      return serializer(source, context);
    }
  };
}
function byobFieldSerializer(size, serializer) {
  return (source, context) => {
    if ("buffer" in context) {
      context.index ??= 0;
      serializer(source, context);
      return size;
    } else {
      const buffer2 = new Uint8Array(size);
      serializer(source, {
        buffer: buffer2,
        index: 0,
        littleEndian: context.littleEndian
      });
      return buffer2;
    }
  };
}

// node_modules/@yume-chan/struct/esm/field/factory.js
// @__NO_SIDE_EFFECTS__
function _field(size, type, serialize, deserialize, options) {
  const field2 = {
    size,
    type,
    serialize: type === "default" ? defaultFieldSerializer(serialize) : byobFieldSerializer(size, serialize),
    deserialize: bipedal(deserialize),
    omitInit: options?.omitInit
  };
  if (options?.init) {
    field2.init = options.init;
  }
  return field2;
}
var field = _field;

// node_modules/@yume-chan/struct/esm/buffer.js
var EmptyUint8Array = new Uint8Array(0);
function copyMaybeDifferentLength(dest, source, index, length) {
  if (source.length < length) {
    dest.set(source, index);
    dest.fill(0, index + source.length, index + length);
  } else if (source.length === length) {
    dest.set(source, index);
  } else {
    dest.set(source.subarray(0, length), index);
  }
}
// @__NO_SIDE_EFFECTS__
function buffer(lengthOrField, converter) {
  if (typeof lengthOrField === "number") {
    let serialize;
    let deserialize2;
    let init2;
    if (lengthOrField === 0) {
      serialize = () => {
      };
      if (converter) {
        deserialize2 = function* () {
          return converter.convert(EmptyUint8Array);
        };
      } else {
        deserialize2 = function* () {
          return EmptyUint8Array;
        };
      }
    } else {
      serialize = (value, { buffer: buffer2, index }) => copyMaybeDifferentLength(buffer2, value, index, lengthOrField);
      if (converter) {
        deserialize2 = function* (then, reader) {
          const array = reader.readExactly(lengthOrField);
          return converter.convert(yield* then(array));
        };
        init2 = (value) => converter.back(value);
      } else {
        deserialize2 = function* (_then, reader) {
          const array = reader.readExactly(lengthOrField);
          return array;
        };
      }
    }
    return field(lengthOrField, "byob", serialize, deserialize2, { init: init2 });
  }
  if ((typeof lengthOrField === "object" || typeof lengthOrField === "function") && "serialize" in lengthOrField) {
    let deserialize2;
    let init2;
    if (converter) {
      deserialize2 = function* (then, reader, context) {
        const length = yield* then(lengthOrField.deserialize(reader, context));
        const array = length !== 0 ? reader.readExactly(length) : EmptyUint8Array;
        return converter.convert(yield* then(array));
      };
      init2 = (value) => converter.back(value);
    } else {
      deserialize2 = function* (then, reader, context) {
        const length = yield* then(lengthOrField.deserialize(reader, context));
        const array = length !== 0 ? reader.readExactly(length) : EmptyUint8Array;
        return array;
      };
    }
    return field(lengthOrField.size, "default", (value, { littleEndian }) => {
      if (lengthOrField.type === "default") {
        const lengthBuffer = lengthOrField.serialize(value.length, {
          littleEndian
        });
        if (value.length === 0) {
          return lengthBuffer;
        }
        const result = new Uint8Array(lengthBuffer.length + value.length);
        result.set(lengthBuffer, 0);
        result.set(value, lengthBuffer.length);
        return result;
      } else {
        const result = new Uint8Array(lengthOrField.size + value.length);
        lengthOrField.serialize(value.length, {
          buffer: result,
          index: 0,
          littleEndian
        });
        result.set(value, lengthOrField.size);
        return result;
      }
    }, deserialize2, { init: init2 });
  }
  if (typeof lengthOrField === "string") {
    let deserialize2;
    let init2;
    if (converter) {
      deserialize2 = function* (then, reader, { dependencies }) {
        const length = dependencies[lengthOrField];
        const array = length !== 0 ? reader.readExactly(length) : EmptyUint8Array;
        return converter.convert(yield* then(array));
      };
      init2 = (value, dependencies) => {
        const array = converter.back(value);
        dependencies[lengthOrField] = array.length;
        return array;
      };
    } else {
      deserialize2 = function* (_then, reader, { dependencies }) {
        const length = dependencies[lengthOrField];
        const array = length !== 0 ? reader.readExactly(length) : EmptyUint8Array;
        return array;
      };
      init2 = (value, dependencies) => {
        const array = value;
        dependencies[lengthOrField] = array.length;
        return array;
      };
    }
    return field(0, "default", (source) => source, deserialize2, { init: init2 });
  }
  let deserialize;
  let init;
  if (converter) {
    deserialize = function* (then, reader, { dependencies }) {
      const rawLength = dependencies[lengthOrField.field];
      const length = lengthOrField.convert(rawLength);
      const array = length !== 0 ? reader.readExactly(length) : EmptyUint8Array;
      return converter.convert(yield* then(array));
    };
    init = (value, dependencies) => {
      const array = converter.back(value);
      dependencies[lengthOrField.field] = lengthOrField.back(array.length);
      return array;
    };
  } else {
    deserialize = function* (_then, reader, { dependencies }) {
      const rawLength = dependencies[lengthOrField.field];
      const length = lengthOrField.convert(rawLength);
      const array = length !== 0 ? reader.readExactly(length) : EmptyUint8Array;
      return array;
    };
    init = (value, dependencies) => {
      const array = value;
      dependencies[lengthOrField.field] = lengthOrField.back(array.length);
      return array;
    };
  }
  return field(0, "default", (source) => source, deserialize, { init });
}

// node_modules/@yume-chan/struct/esm/readable.js
var ExactReadableEndedError = class extends Error {
  constructor() {
    super("ExactReadable ended");
  }
};
var Uint8ArrayExactReadable = class {
  #data;
  #position;
  get position() {
    return this.#position;
  }
  constructor(data) {
    this.#data = data;
    this.#position = 0;
  }
  readExactly(length) {
    if (this.#position + length > this.#data.length) {
      throw new ExactReadableEndedError();
    }
    const result = this.#data.subarray(this.#position, this.#position + length);
    this.#position += length;
    return result;
  }
};

// node_modules/@yume-chan/struct/esm/struct.js
var StructDeserializeError = class extends Error {
  constructor(message) {
    super(message);
  }
};
var StructNotEnoughDataError = class extends StructDeserializeError {
  constructor() {
    super("The underlying readable was ended before the struct was fully deserialized");
  }
};
var StructEmptyError = class extends StructDeserializeError {
  constructor() {
    super("The underlying readable doesn't contain any more struct");
  }
};
// @__NO_SIDE_EFFECTS__
function struct(fields, options) {
  const fieldList = Object.entries(fields);
  let size = 0;
  let byob = true;
  for (const [, field2] of fieldList) {
    size += field2.size;
    if (byob && field2.type !== "byob") {
      byob = false;
    }
  }
  const littleEndian = options.littleEndian;
  const extra = options.extra ? Object.getOwnPropertyDescriptors(options.extra) : void 0;
  return {
    littleEndian,
    fields,
    extra: options.extra,
    type: byob ? "byob" : "default",
    size,
    serialize(source, bufferOrContext) {
      const temp = { ...source };
      for (const [key, field2] of fieldList) {
        if (key in temp && "init" in field2) {
          const result = field2.init?.(temp[key], temp);
          temp[key] = result;
        }
      }
      const sizes = new Array(fieldList.length);
      const buffers = new Array(fieldList.length);
      {
        const context2 = { littleEndian };
        for (const [index2, [key, field2]] of fieldList.entries()) {
          if (field2.type === "byob") {
            sizes[index2] = field2.size;
          } else {
            buffers[index2] = field2.serialize(temp[key], context2);
            sizes[index2] = buffers[index2].length;
          }
        }
      }
      const size2 = sizes.reduce((sum, size3) => sum + size3, 0);
      let externalBuffer;
      let buffer2;
      let index;
      if (bufferOrContext instanceof Uint8Array) {
        if (bufferOrContext.length < size2) {
          throw new Error("Buffer too small");
        }
        externalBuffer = true;
        buffer2 = bufferOrContext;
        index = 0;
      } else if (typeof bufferOrContext === "object" && "buffer" in bufferOrContext) {
        externalBuffer = true;
        buffer2 = bufferOrContext.buffer;
        index = bufferOrContext.index ?? 0;
        if (buffer2.length - index < size2) {
          throw new Error("Buffer too small");
        }
      } else {
        externalBuffer = false;
        buffer2 = new Uint8Array(size2);
        index = 0;
      }
      const context = {
        buffer: buffer2,
        index,
        littleEndian
      };
      for (const [index2, [key, field2]] of fieldList.entries()) {
        if (buffers[index2]) {
          buffer2.set(buffers[index2], context.index);
        } else {
          field2.serialize(temp[key], context);
        }
        context.index += sizes[index2];
      }
      if (externalBuffer) {
        return size2;
      } else {
        return buffer2;
      }
    },
    deserialize: bipedal(function* (then, reader) {
      const startPosition = reader.position;
      const result = {};
      const context = {
        dependencies: result,
        littleEndian
      };
      try {
        for (const [key, field2] of fieldList) {
          result[key] = yield* then(field2.deserialize(reader, context));
        }
      } catch (e) {
        if (!(e instanceof ExactReadableEndedError)) {
          throw e;
        }
        if (reader.position === startPosition) {
          throw new StructEmptyError();
        } else {
          throw new StructNotEnoughDataError();
        }
      }
      if (extra) {
        Object.defineProperties(result, extra);
      }
      if (options.postDeserialize) {
        return options.postDeserialize.call(result, result);
      } else {
        return result;
      }
    })
  };
}

// node_modules/@yume-chan/struct/esm/extend.js
// @__NO_SIDE_EFFECTS__
function extend(base, fields, options) {
  return struct(Object.assign({}, base.fields, fields), {
    littleEndian: options?.littleEndian ?? base.littleEndian,
    extra: base.extra,
    postDeserialize: options?.postDeserialize
  });
}

// node_modules/@yume-chan/no-data-view/esm/int32.js
// @__NO_SIDE_EFFECTS__
function getInt32(buffer2, offset, littleEndian) {
  return littleEndian ? buffer2[offset] | buffer2[offset + 1] << 8 | buffer2[offset + 2] << 16 | buffer2[offset + 3] << 24 : buffer2[offset] << 24 | buffer2[offset + 1] << 16 | buffer2[offset + 2] << 8 | buffer2[offset + 3];
}
function setInt32(buffer2, offset, value, littleEndian) {
  if (littleEndian) {
    buffer2[offset] = value;
    buffer2[offset + 1] = value >> 8;
    buffer2[offset + 2] = value >> 16;
    buffer2[offset + 3] = value >> 24;
  } else {
    buffer2[offset] = value >> 24;
    buffer2[offset + 1] = value >> 16;
    buffer2[offset + 2] = value >> 8;
    buffer2[offset + 3] = value;
  }
}

// node_modules/@yume-chan/no-data-view/esm/int64.js
function setInt64LittleEndian(buffer2, offset, value) {
  buffer2[offset] = Number(value & 0xffn);
  buffer2[offset + 1] = Number(value >> 8n & 0xffn);
  buffer2[offset + 2] = Number(value >> 16n & 0xffn);
  buffer2[offset + 3] = Number(value >> 24n & 0xffn);
  buffer2[offset + 4] = Number(value >> 32n & 0xffn);
  buffer2[offset + 5] = Number(value >> 40n & 0xffn);
  buffer2[offset + 6] = Number(value >> 48n & 0xffn);
  buffer2[offset + 7] = Number(value >> 56n & 0xffn);
}
function setInt64BigEndian(buffer2, offset, value) {
  buffer2[offset] = Number(value >> 56n & 0xffn);
  buffer2[offset + 1] = Number(value >> 48n & 0xffn);
  buffer2[offset + 2] = Number(value >> 40n & 0xffn);
  buffer2[offset + 3] = Number(value >> 32n & 0xffn);
  buffer2[offset + 4] = Number(value >> 24n & 0xffn);
  buffer2[offset + 5] = Number(value >> 16n & 0xffn);
  buffer2[offset + 6] = Number(value >> 8n & 0xffn);
  buffer2[offset + 7] = Number(value & 0xffn);
}

// node_modules/@yume-chan/no-data-view/esm/uint32.js
// @__NO_SIDE_EFFECTS__
function getUint32LittleEndian(buffer2, offset) {
  return (buffer2[offset] | buffer2[offset + 1] << 8 | buffer2[offset + 2] << 16 | buffer2[offset + 3] << 24) >>> 0;
}
// @__NO_SIDE_EFFECTS__
function getUint32(buffer2, offset, littleEndian) {
  return littleEndian ? (buffer2[offset] | buffer2[offset + 1] << 8 | buffer2[offset + 2] << 16 | buffer2[offset + 3] << 24) >>> 0 : (buffer2[offset] << 24 | buffer2[offset + 1] << 16 | buffer2[offset + 2] << 8 | buffer2[offset + 3]) >>> 0;
}
function setUint32LittleEndian(buffer2, offset, value) {
  buffer2[offset] = value;
  buffer2[offset + 1] = value >> 8;
  buffer2[offset + 2] = value >> 16;
  buffer2[offset + 3] = value >> 24;
}
function setUint32(buffer2, offset, value, littleEndian) {
  if (littleEndian) {
    buffer2[offset] = value;
    buffer2[offset + 1] = value >> 8;
    buffer2[offset + 2] = value >> 16;
    buffer2[offset + 3] = value >> 24;
  } else {
    buffer2[offset] = value >> 24;
    buffer2[offset + 1] = value >> 16;
    buffer2[offset + 2] = value >> 8;
    buffer2[offset + 3] = value;
  }
}

// node_modules/@yume-chan/no-data-view/esm/uint64.js
function getUint64BigEndian(buffer2, offset) {
  return BigInt(buffer2[offset]) << 56n | BigInt(buffer2[offset + 1]) << 48n | BigInt(buffer2[offset + 2]) << 40n | BigInt(buffer2[offset + 3]) << 32n | BigInt(buffer2[offset + 4]) << 24n | BigInt(buffer2[offset + 5]) << 16n | BigInt(buffer2[offset + 6]) << 8n | BigInt(buffer2[offset + 7]);
}
function getUint64(buffer2, offset, littleEndian) {
  return littleEndian ? BigInt(buffer2[offset]) | BigInt(buffer2[offset + 1]) << 8n | BigInt(buffer2[offset + 2]) << 16n | BigInt(buffer2[offset + 3]) << 24n | BigInt(buffer2[offset + 4]) << 32n | BigInt(buffer2[offset + 5]) << 40n | BigInt(buffer2[offset + 6]) << 48n | BigInt(buffer2[offset + 7]) << 56n : BigInt(buffer2[offset]) << 56n | BigInt(buffer2[offset + 1]) << 48n | BigInt(buffer2[offset + 2]) << 40n | BigInt(buffer2[offset + 3]) << 32n | BigInt(buffer2[offset + 4]) << 24n | BigInt(buffer2[offset + 5]) << 16n | BigInt(buffer2[offset + 6]) << 8n | BigInt(buffer2[offset + 7]);
}
function setUint64(buffer2, offset, value, littleEndian) {
  if (littleEndian) {
    buffer2[offset] = Number(value & 0xffn);
    buffer2[offset + 1] = Number(value >> 8n & 0xffn);
    buffer2[offset + 2] = Number(value >> 16n & 0xffn);
    buffer2[offset + 3] = Number(value >> 24n & 0xffn);
    buffer2[offset + 4] = Number(value >> 32n & 0xffn);
    buffer2[offset + 5] = Number(value >> 40n & 0xffn);
    buffer2[offset + 6] = Number(value >> 48n & 0xffn);
    buffer2[offset + 7] = Number(value >> 56n & 0xffn);
  } else {
    buffer2[offset] = Number(value >> 56n & 0xffn);
    buffer2[offset + 1] = Number(value >> 48n & 0xffn);
    buffer2[offset + 2] = Number(value >> 40n & 0xffn);
    buffer2[offset + 3] = Number(value >> 32n & 0xffn);
    buffer2[offset + 4] = Number(value >> 24n & 0xffn);
    buffer2[offset + 5] = Number(value >> 16n & 0xffn);
    buffer2[offset + 6] = Number(value >> 8n & 0xffn);
    buffer2[offset + 7] = Number(value & 0xffn);
  }
}

// node_modules/@yume-chan/struct/esm/number.js
// @__NO_SIDE_EFFECTS__
function number(size, serialize, deserialize) {
  const fn = (() => fn);
  Object.assign(fn, field(size, "byob", serialize, deserialize));
  return fn;
}
var u8 = /* @__PURE__ */ number(1, (value, { buffer: buffer2, index }) => {
  buffer2[index] = value;
}, function* (then, reader) {
  const data = yield* then(reader.readExactly(1));
  return data[0];
});
var u32 = /* @__PURE__ */ number(4, (value, { buffer: buffer2, index, littleEndian }) => {
  setUint32(buffer2, index, value, littleEndian);
}, function* (then, reader, { littleEndian }) {
  const data = yield* then(reader.readExactly(4));
  return getUint32(data, 0, littleEndian);
});
var s32 = /* @__PURE__ */ number(4, (value, { buffer: buffer2, index, littleEndian }) => {
  setInt32(buffer2, index, value, littleEndian);
}, function* (then, reader, { littleEndian }) {
  const data = yield* then(reader.readExactly(4));
  return getInt32(data, 0, littleEndian);
});
var u64 = /* @__PURE__ */ number(8, (value, { buffer: buffer2, index, littleEndian }) => {
  setUint64(buffer2, index, value, littleEndian);
}, function* (then, reader, { littleEndian }) {
  const data = yield* then(reader.readExactly(8));
  return getUint64(data, 0, littleEndian);
});

// node_modules/@yume-chan/struct/esm/utils.js
var { TextEncoder, TextDecoder } = globalThis;
var SharedEncoder = /* @__PURE__ */ new TextEncoder();
var SharedDecoder = /* @__PURE__ */ new TextDecoder();
// @__NO_SIDE_EFFECTS__
function encodeUtf8(input) {
  return SharedEncoder.encode(input);
}
// @__NO_SIDE_EFFECTS__
function decodeUtf8(buffer2) {
  return SharedDecoder.decode(buffer2);
}

// node_modules/@yume-chan/struct/esm/string.js
var string = (/* @__NO_SIDE_EFFECTS__ */ (lengthOrField) => {
  const field2 = buffer(lengthOrField, {
    convert: decodeUtf8,
    back: encodeUtf8
  });
  field2.as = () => field2;
  return field2;
});

// node_modules/@yume-chan/stream-extra/esm/stream.js
var { AbortController } = globalThis;
var ReadableStream = /* @__PURE__ */ (() => {
  const { ReadableStream: ReadableStream2 } = globalThis;
  if (!ReadableStream2.from) {
    ReadableStream2.from = function(iterable) {
      const iterator = Symbol.asyncIterator in iterable ? iterable[Symbol.asyncIterator]() : iterable[Symbol.iterator]();
      return new ReadableStream2({
        async pull(controller) {
          const result = await iterator.next();
          if (result.done) {
            controller.close();
            return;
          }
          controller.enqueue(result.value);
        },
        async cancel(reason) {
          await iterator.return?.(reason);
        }
      });
    };
  }
  if (!ReadableStream2.prototype[Symbol.asyncIterator] || !ReadableStream2.prototype.values) {
    ReadableStream2.prototype.values = async function* (options) {
      const reader = this.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            return;
          }
          yield value;
        }
      } finally {
        if (!options?.preventCancel) {
          await reader.cancel();
        }
        reader.releaseLock();
      }
    };
    ReadableStream2.prototype[Symbol.asyncIterator] = // eslint-disable-next-line @typescript-eslint/unbound-method
    ReadableStream2.prototype.values;
  }
  return ReadableStream2;
})();
var { WritableStream, TransformStream } = globalThis;

// node_modules/@yume-chan/stream-extra/esm/task-queue.js
var TaskQueue = class {
  #ready;
  #disposed = false;
  enqueue(task, bail = false) {
    if (this.#disposed) {
      throw new Error("TaskQueue is disposed");
    }
    if (!this.#ready) {
      try {
        const result2 = task();
        if (isPromiseLike(result2)) {
          this.#ready = result2.then(() => {
          }, (e) => {
            if (bail) {
              throw e;
            }
          });
        }
        return result2;
      } catch (e) {
        if (bail) {
          const promise = Promise.reject(e);
          void promise.catch(() => {
          });
          this.#ready = promise;
        }
        throw e;
      }
    }
    const result = this.#ready.then(() => {
      if (this.#disposed) {
        throw new Error("TaskQueue is disposed");
      }
      return task();
    });
    this.#ready = result.then(() => {
    }, (e) => {
      if (bail || this.#disposed) {
        throw e;
      }
    });
    return result;
  }
  dispose() {
    this.#disposed = true;
  }
};

// node_modules/@yume-chan/stream-extra/esm/push-readable.js
var PushReadableStream = class extends ReadableStream {
  /**
   * Create a new `PushReadableStream` from a source.
   *
   * @param source If `source` returns a `Promise`, the stream will be closed
   * when the `Promise` is resolved, and be errored when the `Promise` is rejected.
   * @param strategy
   */
  constructor(source, strategy, logger) {
    let controller;
    const tasks = new TaskQueue();
    let zeroHighWaterMarkAllowEnqueue = false;
    let waterMarkLow;
    const abortController = new AbortController();
    let stopped = false;
    const enqueue = (chunk) => {
      logger?.({
        source: "producer",
        operation: "enqueue",
        value: chunk,
        phase: "start"
      });
      if (abortController.signal.aborted) {
        logger?.({
          source: "producer",
          operation: "enqueue",
          value: chunk,
          phase: "ignored"
        });
        return false;
      }
      if (controller.desiredSize === null) {
        controller.enqueue(chunk);
        throw new Error("unreachable");
      }
      if (zeroHighWaterMarkAllowEnqueue) {
        zeroHighWaterMarkAllowEnqueue = false;
        controller.enqueue(chunk);
        logger?.({
          source: "producer",
          operation: "enqueue",
          value: chunk,
          phase: "complete"
        });
        return true;
      }
      if (controller.desiredSize <= 0) {
        logger?.({
          source: "producer",
          operation: "enqueue",
          value: chunk,
          phase: "waiting"
        });
        waterMarkLow = new PromiseResolver();
        return waterMarkLow.promise.then(() => {
          controller.enqueue(chunk);
          logger?.({
            source: "producer",
            operation: "enqueue",
            value: chunk,
            phase: "complete"
          });
          return true;
        }, () => {
          logger?.({
            source: "producer",
            operation: "enqueue",
            value: chunk,
            phase: "ignored"
          });
          return false;
        });
      }
      controller.enqueue(chunk);
      logger?.({
        source: "producer",
        operation: "enqueue",
        value: chunk,
        phase: "complete"
      });
      return true;
    };
    const close = (explicit) => {
      logger?.({
        source: "producer",
        operation: "close",
        explicit,
        phase: "start"
      });
      if (abortController.signal.aborted || stopped && !explicit) {
        logger?.({
          source: "producer",
          operation: "close",
          explicit,
          phase: "ignored"
        });
        return;
      }
      controller.close();
      stopped = true;
      waterMarkLow?.reject();
      logger?.({
        source: "producer",
        operation: "close",
        explicit,
        phase: "complete"
      });
    };
    const error = (error2, explicit) => {
      logger?.({
        source: "producer",
        operation: "error",
        explicit,
        phase: "start"
      });
      stopped = true;
      controller.error(error2);
      waterMarkLow?.reject();
      logger?.({
        source: "producer",
        operation: "error",
        explicit,
        phase: "complete"
      });
    };
    super({
      start: (controller_) => {
        controller = controller_;
        const result = source({
          abortSignal: abortController.signal,
          enqueue: async (chunk) => (
            // Run `enqueue`s in serial
            // Use `async/await` to always return a `Promise`
            await tasks.enqueue(() => enqueue(chunk))
          ),
          close() {
            close(true);
          },
          error(e) {
            error(e, true);
          }
        });
        if (!stopped && isPromiseLike(result)) {
          result.then(() => close(false), (e) => error(e, false));
        }
      },
      pull: () => {
        logger?.({
          source: "consumer",
          operation: "pull",
          phase: "start"
        });
        if (waterMarkLow) {
          waterMarkLow.resolve(void 0);
          waterMarkLow = void 0;
        } else if (strategy?.highWaterMark === 0) {
          zeroHighWaterMarkAllowEnqueue = true;
        }
        logger?.({
          source: "consumer",
          operation: "pull",
          phase: "complete"
        });
      },
      cancel: (reason) => {
        logger?.({
          source: "consumer",
          operation: "cancel",
          phase: "start"
        });
        stopped = true;
        abortController.abort(reason);
        waterMarkLow?.reject();
        logger?.({
          source: "consumer",
          operation: "cancel",
          phase: "complete"
        });
      }
    }, strategy);
  }
};

// node_modules/@yume-chan/stream-extra/esm/try-close.js
function tryClose(value) {
  try {
    const result = value.close();
    if (isPromiseLike(result)) {
      return result.then(() => true, () => false);
    }
    return true;
  } catch {
    return false;
  }
}
async function tryCancel(stream) {
  try {
    await stream.cancel();
    return true;
  } catch {
    return false;
  }
}

// node_modules/@yume-chan/stream-extra/esm/buffered.js
var BufferedReadableStream = class {
  #buffered;
  // PERF: `subarray` is slow
  // don't use it until absolutely necessary
  #bufferedOffset = 0;
  #bufferedLength = 0;
  #position = 0;
  get position() {
    return this.#position;
  }
  stream;
  reader;
  constructor(stream) {
    this.stream = stream;
    this.reader = stream.getReader();
  }
  #readBuffered(length) {
    if (!this.#buffered) {
      return void 0;
    }
    const value = this.#buffered.subarray(this.#bufferedOffset, this.#bufferedOffset + length);
    if (this.#bufferedLength > length) {
      this.#position += length;
      this.#bufferedOffset += length;
      this.#bufferedLength -= length;
      return value;
    }
    this.#position += this.#bufferedLength;
    this.#buffered = void 0;
    this.#bufferedOffset = 0;
    this.#bufferedLength = 0;
    return value;
  }
  async #readSource(length) {
    const { done, value } = await this.reader.read();
    if (done) {
      throw new ExactReadableEndedError();
    }
    if (value.length > length) {
      this.#buffered = value;
      this.#bufferedOffset = length;
      this.#bufferedLength = value.length - length;
      this.#position += length;
      return value.subarray(0, length);
    }
    this.#position += value.length;
    return value;
  }
  iterateExactly(length) {
    let state = this.#buffered ? 0 : 1;
    return {
      next: () => {
        switch (state) {
          case 0: {
            const value = this.#readBuffered(length);
            if (value.length === length) {
              state = 2;
            } else {
              length -= value.length;
              state = 1;
            }
            return { done: false, value };
          }
          case 1:
            state = 3;
            return {
              done: false,
              value: this.#readSource(length).then((value) => {
                if (value.length === length) {
                  state = 2;
                } else {
                  length -= value.length;
                  state = 1;
                }
                return value;
              })
            };
          case 2:
            return { done: true, value: void 0 };
          case 3:
            throw new Error("Can't call `next` before previous Promise resolves");
          default:
            throw new Error("unreachable");
        }
      }
    };
  }
  readExactly = bipedal(function* (then, length) {
    let result;
    let index = 0;
    const initial = this.#readBuffered(length);
    if (initial) {
      if (initial.length === length) {
        return initial;
      }
      result = new Uint8Array(length);
      result.set(initial, index);
      index += initial.length;
      length -= initial.length;
    } else {
      result = new Uint8Array(length);
    }
    while (length > 0) {
      const value = yield* then(this.#readSource(length));
      result.set(value, index);
      index += value.length;
      length -= value.length;
    }
    return result;
  });
  /**
   * Return a readable stream with unconsumed data (if any) and
   * all data from the wrapped stream.
   * @returns A `ReadableStream`
   */
  release() {
    if (this.#bufferedLength > 0) {
      return new PushReadableStream(async (controller) => {
        const buffered = this.#buffered.subarray(this.#bufferedOffset);
        await controller.enqueue(buffered);
        controller.abortSignal.addEventListener("abort", () => {
          void tryCancel(this.reader);
        });
        while (true) {
          const { done, value } = await this.reader.read();
          if (done) {
            return;
          }
          await controller.enqueue(value);
        }
      });
    } else {
      this.reader.releaseLock();
      return this.stream;
    }
  }
  async cancel(reason) {
    await this.reader.cancel(reason);
  }
};

// node_modules/@yume-chan/stream-extra/esm/buffered-transform.js
var BufferedTransformStream = class {
  #readable;
  get readable() {
    return this.#readable;
  }
  #writable;
  get writable() {
    return this.#writable;
  }
  constructor(transform) {
    let bufferedStreamController;
    let writableStreamController;
    const buffered = new BufferedReadableStream(new PushReadableStream((controller) => {
      bufferedStreamController = controller;
    }));
    this.#readable = new ReadableStream({
      async pull(controller) {
        try {
          const value = await transform(buffered);
          controller.enqueue(value);
        } catch (e) {
          if (e instanceof StructEmptyError) {
            controller.close();
            return;
          }
          throw e;
        }
      },
      cancel: (reason) => {
        return writableStreamController.error(reason);
      }
    });
    this.#writable = new WritableStream({
      start(controller) {
        writableStreamController = controller;
      },
      async write(chunk) {
        await bufferedStreamController.enqueue(chunk);
      },
      abort() {
        bufferedStreamController.close();
      },
      close() {
        bufferedStreamController.close();
      }
    });
  }
};

// node_modules/@yume-chan/stream-extra/esm/concat.js
var ConcatStringStream = class {
  // PERF: rope (concat strings) is faster than `[].join('')`
  #result = "";
  #resolver = new PromiseResolver();
  #writable = new WritableStream({
    write: (chunk) => {
      this.#result += chunk;
    },
    close: () => {
      this.#resolver.resolve(this.#result);
      this.#readableController.enqueue(this.#result);
      this.#readableController.close();
    },
    abort: (reason) => {
      this.#resolver.reject(reason);
      this.#readableController.error(reason);
    }
  });
  get writable() {
    return this.#writable;
  }
  #readableController;
  #readable = new ReadableStream({
    start: (controller) => {
      this.#readableController = controller;
    }
  });
  get readable() {
    return this.#readable;
  }
  constructor() {
    void Object.defineProperties(this.#readable, {
      then: {
        get: () => this.#resolver.promise.then.bind(this.#resolver.promise)
      },
      catch: {
        get: () => this.#resolver.promise.catch.bind(this.#resolver.promise)
      },
      finally: {
        get: () => this.#resolver.promise.finally.bind(this.#resolver.promise)
      }
    });
  }
};
var ConcatBufferStream = class {
  #segments = [];
  #resolver = new PromiseResolver();
  #writable = new WritableStream({
    write: (chunk) => {
      this.#segments.push(chunk);
    },
    close: () => {
      let result;
      let offset = 0;
      switch (this.#segments.length) {
        case 0:
          result = EmptyUint8Array;
          break;
        case 1:
          result = this.#segments[0];
          break;
        default:
          result = new Uint8Array(this.#segments.reduce((prev, item) => prev + item.length, 0));
          for (const segment of this.#segments) {
            result.set(segment, offset);
            offset += segment.length;
          }
          break;
      }
      this.#resolver.resolve(result);
      this.#readableController.enqueue(result);
      this.#readableController.close();
    },
    abort: (reason) => {
      this.#resolver.reject(reason);
      this.#readableController.error(reason);
    }
  });
  get writable() {
    return this.#writable;
  }
  #readableController;
  #readable = new ReadableStream({
    start: (controller) => {
      this.#readableController = controller;
    }
  });
  get readable() {
    return this.#readable;
  }
  constructor() {
    void Object.defineProperties(this.#readable, {
      then: {
        get: () => this.#resolver.promise.then.bind(this.#resolver.promise)
      },
      catch: {
        get: () => this.#resolver.promise.catch.bind(this.#resolver.promise)
      },
      finally: {
        get: () => this.#resolver.promise.finally.bind(this.#resolver.promise)
      }
    });
  }
};

// node_modules/@yume-chan/stream-extra/esm/consumable/readable.js
var ConsumableReadableStream = class _ConsumableReadableStream extends ReadableStream {
  static async enqueue(controller, chunk) {
    const output = new Consumable(chunk);
    controller.enqueue(output);
    await output.consumed;
  }
  constructor(source, strategy) {
    let wrappedController;
    let wrappedStrategy;
    if (strategy) {
      wrappedStrategy = {};
      if ("highWaterMark" in strategy) {
        wrappedStrategy.highWaterMark = strategy.highWaterMark;
      }
      if ("size" in strategy) {
        wrappedStrategy.size = (chunk) => {
          return strategy.size(chunk.value);
        };
      }
    }
    super({
      start(controller) {
        wrappedController = {
          enqueue(chunk) {
            return _ConsumableReadableStream.enqueue(controller, chunk);
          },
          close() {
            controller.close();
          },
          error(reason) {
            controller.error(reason);
          }
        };
        return source.start?.(wrappedController);
      },
      pull() {
        return source.pull?.(wrappedController);
      },
      cancel(reason) {
        return source.cancel?.(reason);
      }
    }, wrappedStrategy);
  }
};

// node_modules/@yume-chan/stream-extra/esm/consumable/wrap-byte-readable.js
var ConsumableWrapByteReadableStream = class extends ReadableStream {
  constructor(stream, chunkSize, min) {
    const reader = stream.getReader({ mode: "byob" });
    let array = new Uint8Array(chunkSize);
    super({
      async pull(controller) {
        const { done, value } = await reader.read(array, { min });
        if (done) {
          controller.close();
          return;
        }
        await ConsumableReadableStream.enqueue(controller, value);
        array = new Uint8Array(value.buffer);
      },
      cancel(reason) {
        return reader.cancel(reason);
      }
    });
  }
};

// node_modules/@yume-chan/stream-extra/esm/consumable/wrap-writable.js
var ConsumableWrapWritableStream = class extends WritableStream {
  constructor(stream) {
    const writer = stream.getWriter();
    super({
      write(chunk) {
        return chunk.tryConsume((chunk2) => writer.write(chunk2));
      },
      abort(reason) {
        return writer.abort(reason);
      },
      close() {
        return writer.close();
      }
    });
  }
};

// node_modules/@yume-chan/stream-extra/esm/consumable/writable.js
var ConsumableWritableStream = class extends WritableStream {
  static async write(writer, value) {
    const consumable = new Consumable(value);
    await writer.write(consumable);
    await consumable.consumed;
  }
  constructor(sink, strategy) {
    let wrappedStrategy;
    if (strategy) {
      wrappedStrategy = {};
      if ("highWaterMark" in strategy) {
        wrappedStrategy.highWaterMark = strategy.highWaterMark;
      }
      if ("size" in strategy) {
        wrappedStrategy.size = (chunk) => {
          return strategy.size(chunk instanceof Consumable ? chunk.value : chunk);
        };
      }
    }
    super({
      start(controller) {
        return sink.start?.(controller);
      },
      write(chunk, controller) {
        return chunk.tryConsume((chunk2) => sink.write?.(chunk2, controller));
      },
      abort(reason) {
        return sink.abort?.(reason);
      },
      close() {
        return sink.close?.();
      }
    }, wrappedStrategy);
  }
};

// node_modules/@yume-chan/stream-extra/esm/task.js
var { console: console2 } = globalThis;
var createTask = /* @__PURE__ */ (() => console2?.createTask?.bind(console2) ?? (() => ({
  run(callback) {
    return callback();
  }
})))();

// node_modules/@yume-chan/stream-extra/esm/consumable.js
var Consumable = class {
  static WritableStream = ConsumableWritableStream;
  static WrapWritableStream = ConsumableWrapWritableStream;
  static ReadableStream = ConsumableReadableStream;
  static WrapByteReadableStream = ConsumableWrapByteReadableStream;
  #task;
  #resolver;
  value;
  consumed;
  constructor(value) {
    this.#task = createTask("Consumable");
    this.value = value;
    this.#resolver = new PromiseResolver();
    this.consumed = this.#resolver.promise;
  }
  consume() {
    this.#resolver.resolve();
  }
  error(error) {
    this.#resolver.reject(error);
  }
  tryConsume(callback) {
    try {
      let result = this.#task.run(() => callback(this.value));
      if (isPromiseLike(result)) {
        result = result.then((value) => {
          this.#resolver.resolve();
          return value;
        }, (e) => {
          this.#resolver.reject(e);
          throw e;
        });
      } else {
        this.#resolver.resolve();
      }
      return result;
    } catch (e) {
      this.#resolver.reject(e);
      throw e;
    }
  }
};

// node_modules/@yume-chan/stream-extra/esm/maybe-consumable/index.js
var maybe_consumable_exports = {};
__export(maybe_consumable_exports, {
  WrapWritableStream: () => MaybeConsumableWrapWritableStream,
  WritableStream: () => MaybeConsumableWritableStream,
  getValue: () => getValue,
  tryConsume: () => tryConsume
});

// node_modules/@yume-chan/stream-extra/esm/maybe-consumable/utils.js
function getValue(value) {
  return value instanceof Consumable ? value.value : value;
}
function tryConsume(value, callback) {
  if (value instanceof Consumable) {
    return value.tryConsume(callback);
  } else {
    return callback(value);
  }
}

// node_modules/@yume-chan/stream-extra/esm/maybe-consumable/wrap-writable.js
var MaybeConsumableWrapWritableStream = class extends WritableStream {
  constructor(stream) {
    const writer = stream.getWriter();
    super({
      write(chunk) {
        return tryConsume(chunk, (chunk2) => writer.write(chunk2));
      },
      abort(reason) {
        return writer.abort(reason);
      },
      close() {
        return writer.close();
      }
    });
  }
};

// node_modules/@yume-chan/stream-extra/esm/maybe-consumable/writable.js
var MaybeConsumableWritableStream = class extends WritableStream {
  constructor(sink, strategy) {
    let wrappedStrategy;
    if (strategy) {
      wrappedStrategy = {};
      if ("highWaterMark" in strategy) {
        wrappedStrategy.highWaterMark = strategy.highWaterMark;
      }
      if ("size" in strategy) {
        wrappedStrategy.size = (chunk) => {
          return strategy.size(chunk instanceof Consumable ? chunk.value : chunk);
        };
      }
    }
    super({
      start(controller) {
        return sink.start?.(controller);
      },
      write(chunk, controller) {
        return tryConsume(chunk, (chunk2) => sink.write?.(chunk2, controller));
      },
      abort(reason) {
        return sink.abort?.(reason);
      },
      close() {
        return sink.close?.();
      }
    }, wrappedStrategy);
  }
};

// node_modules/@yume-chan/stream-extra/esm/distribution.js
var BufferCombiner = class {
  #capacity;
  #buffer;
  #offset;
  #available;
  constructor(size) {
    this.#capacity = size;
    this.#buffer = new Uint8Array(size);
    this.#offset = 0;
    this.#available = size;
  }
  /**
   * Pushes data to the combiner.
   * @param data The input data to be split or combined.
   * @returns
   * A generator that yields buffers of specified size.
   * It may yield the same buffer multiple times, consume the data before calling `next`.
   */
  *push(data) {
    let offset = 0;
    let available = data.length;
    if (this.#offset !== 0) {
      if (available >= this.#available) {
        this.#buffer.set(data.subarray(0, this.#available), this.#offset);
        offset += this.#available;
        available -= this.#available;
        yield this.#buffer;
        this.#offset = 0;
        this.#available = this.#capacity;
        if (available === 0) {
          return;
        }
      } else {
        this.#buffer.set(data, this.#offset);
        this.#offset += available;
        this.#available -= available;
        return;
      }
    }
    while (available >= this.#capacity) {
      const end = offset + this.#capacity;
      yield data.subarray(offset, end);
      offset = end;
      available -= this.#capacity;
    }
    if (available > 0) {
      this.#buffer.set(data.subarray(offset), this.#offset);
      this.#offset += available;
      this.#available -= available;
    }
  }
  flush() {
    if (this.#offset === 0) {
      return void 0;
    }
    const output = this.#buffer.subarray(0, this.#offset);
    this.#offset = 0;
    this.#available = this.#capacity;
    return output;
  }
};
var DistributionStream = class extends TransformStream {
  constructor(size, combine = false) {
    const combiner = combine ? new BufferCombiner(size) : void 0;
    super({
      async transform(chunk, controller) {
        await maybe_consumable_exports.tryConsume(chunk, async (chunk2) => {
          if (combiner) {
            for (const buffer2 of combiner.push(chunk2)) {
              await Consumable.ReadableStream.enqueue(controller, buffer2);
            }
          } else {
            let offset = 0;
            let available = chunk2.length;
            while (available > 0) {
              const end = offset + size;
              await Consumable.ReadableStream.enqueue(controller, chunk2.subarray(offset, end));
              offset = end;
              available -= size;
            }
          }
        });
      },
      flush(controller) {
        if (combiner) {
          const data = combiner.flush();
          if (data) {
            controller.enqueue(data);
          }
        }
      }
    });
  }
};

// node_modules/@yume-chan/stream-extra/esm/wrap-readable.js
function getWrappedReadableStream(wrapper, controller) {
  if ("start" in wrapper) {
    return wrapper.start(controller);
  } else if (typeof wrapper === "function") {
    return wrapper(controller);
  } else {
    return wrapper;
  }
}
var WrapReadableStream = class extends ReadableStream {
  readable;
  #reader;
  constructor(wrapper, strategy) {
    super({
      start: async (controller) => {
        const readable = await getWrappedReadableStream(wrapper, controller);
        this.readable = readable;
        this.#reader = this.readable.getReader();
      },
      pull: async (controller) => {
        const { done, value } = await this.#reader.read().catch((e) => {
          if ("error" in wrapper) {
            wrapper.error(e);
          }
          throw e;
        });
        if (done) {
          controller.close();
          if ("close" in wrapper) {
            await wrapper.close?.();
          }
        } else {
          controller.enqueue(value);
        }
      },
      cancel: async (reason) => {
        await this.#reader.cancel(reason);
        if ("cancel" in wrapper) {
          await wrapper.cancel?.(reason);
        }
      }
    }, strategy);
  }
};

// node_modules/@yume-chan/stream-extra/esm/duplex.js
var NOOP = () => {
};
var DuplexStreamFactory = class {
  #readableControllers = [];
  #writers = [];
  #writableClosed = false;
  get writableClosed() {
    return this.#writableClosed;
  }
  #closed = new PromiseResolver();
  get closed() {
    return this.#closed.promise;
  }
  #options;
  constructor(options) {
    this.#options = options ?? {};
  }
  wrapReadable(readable, strategy) {
    return new WrapReadableStream({
      start: (controller) => {
        this.#readableControllers.push(controller);
        return readable;
      },
      cancel: async () => {
        await this.close();
      },
      close: async () => {
        await this.dispose();
      }
    }, strategy);
  }
  createWritable(stream) {
    const writer = stream.getWriter();
    this.#writers.push(writer);
    return new WritableStream({
      write: async (chunk) => {
        await writer.write(chunk);
      },
      abort: async (reason) => {
        await writer.abort(reason);
        await this.close();
      },
      close: async () => {
        await writer.close().catch(NOOP);
        await this.close();
      }
    });
  }
  async close() {
    if (this.#writableClosed) {
      return;
    }
    this.#writableClosed = true;
    if (await this.#options.close?.() !== false) {
      await this.dispose();
    }
    for (const writer of this.#writers) {
      writer.close().catch(NOOP);
    }
  }
  async dispose() {
    this.#writableClosed = true;
    this.#closed.resolve();
    for (const controller of this.#readableControllers) {
      tryClose(controller);
    }
    await this.#options.dispose?.();
  }
};

// node_modules/@yume-chan/stream-extra/esm/encoding.js
var Global = globalThis;
var TextDecoderStream = Global.TextDecoderStream;
var TextEncoderStream = Global.TextEncoderStream;

// node_modules/@yume-chan/stream-extra/esm/pipe-from.js
function pipeFrom(writable, pair) {
  const writer = pair.writable.getWriter();
  const pipe = pair.readable.pipeTo(writable);
  return new WritableStream({
    async write(chunk) {
      await writer.write(chunk);
    },
    async close() {
      await writer.close();
      await pipe;
    }
  });
}

// node_modules/@yume-chan/stream-extra/esm/struct-deserialize.js
var StructDeserializeStream = class extends BufferedTransformStream {
  constructor(struct2) {
    super((stream) => {
      return struct2.deserialize(stream);
    });
  }
};

// node_modules/@yume-chan/event/esm/disposable.js
var AutoDisposable = class {
  #disposables = [];
  constructor() {
    this.dispose = this.dispose.bind(this);
  }
  addDisposable(disposable) {
    this.#disposables.push(disposable);
    return disposable;
  }
  dispose() {
    for (const disposable of this.#disposables) {
      disposable.dispose();
    }
    this.#disposables = [];
  }
};

// node_modules/@yume-chan/event/esm/event-emitter.js
var EventEmitter = class {
  listeners = [];
  constructor() {
    this.event = this.event.bind(this);
  }
  addEventListener(info) {
    this.listeners.push(info);
    const remove = () => {
      const index = this.listeners.indexOf(info);
      if (index !== -1) {
        this.listeners.splice(index, 1);
      }
    };
    remove.dispose = remove;
    return remove;
  }
  event = (listener, thisArg, ...args) => {
    const info = {
      listener,
      thisArg,
      args
    };
    return this.addEventListener(info);
  };
  fire(e) {
    for (const info of this.listeners.slice()) {
      info.listener.call(info.thisArg, e, ...info.args);
    }
  }
  dispose() {
    this.listeners.length = 0;
  }
};

// node_modules/@yume-chan/event/esm/sticky-event-emitter.js
var Undefined = /* @__PURE__ */ Symbol("undefined");
var StickyEventEmitter = class extends EventEmitter {
  #value = Undefined;
  addEventListener(info) {
    if (this.#value !== Undefined) {
      info.listener.call(info.thisArg, this.#value, ...info.args);
    }
    return super.addEventListener(info);
  }
  fire(e) {
    this.#value = e;
    super.fire(e);
  }
};

// node_modules/@yume-chan/adb/esm/commands/base.js
var AdbServiceBase = class extends AutoDisposable {
  #adb;
  get adb() {
    return this.#adb;
  }
  constructor(adb) {
    super();
    this.#adb = adb;
  }
};

// node_modules/@yume-chan/adb/esm/commands/framebuffer.js
var Version = struct({ version: u32 }, { littleEndian: true });
var AdbFrameBufferV1 = struct({
  bpp: u32,
  size: u32,
  width: u32,
  height: u32,
  red_offset: u32,
  red_length: u32,
  blue_offset: u32,
  blue_length: u32,
  green_offset: u32,
  green_length: u32,
  alpha_offset: u32,
  alpha_length: u32,
  data: buffer("size")
}, { littleEndian: true });
var AdbFrameBufferV2 = struct({
  bpp: u32,
  colorSpace: u32,
  size: u32,
  width: u32,
  height: u32,
  red_offset: u32,
  red_length: u32,
  blue_offset: u32,
  blue_length: u32,
  green_offset: u32,
  green_length: u32,
  alpha_offset: u32,
  alpha_length: u32,
  data: buffer("size")
}, { littleEndian: true });
var AdbFrameBufferError = class extends Error {
  constructor(message, options) {
    super(message, options);
  }
};
var AdbFrameBufferUnsupportedVersionError = class extends AdbFrameBufferError {
  constructor(version) {
    super(`Unsupported FrameBuffer version ${version}`);
  }
};
var AdbFrameBufferForbiddenError = class extends AdbFrameBufferError {
  constructor() {
    super("FrameBuffer is disabled by current app");
  }
};
async function framebuffer(adb) {
  const socket = await adb.createSocket("framebuffer:");
  const stream = new BufferedReadableStream(socket.readable);
  let version;
  try {
    ({ version } = await Version.deserialize(stream));
  } catch (e) {
    if (e instanceof StructEmptyError) {
      throw new AdbFrameBufferForbiddenError();
    }
    throw e;
  }
  switch (version) {
    case 1:
      return await AdbFrameBufferV1.deserialize(stream);
    case 2:
      return await AdbFrameBufferV2.deserialize(stream);
    default:
      throw new AdbFrameBufferUnsupportedVersionError(version);
  }
}

// node_modules/@yume-chan/adb/esm/commands/power.js
var AdbPower = class extends AdbServiceBase {
  reboot(mode = "") {
    return this.adb.createSocketAndWait(`reboot:${mode}`);
  }
  bootloader() {
    return this.reboot("bootloader");
  }
  fastboot() {
    return this.reboot("fastboot");
  }
  recovery() {
    return this.reboot("recovery");
  }
  sideload() {
    return this.reboot("sideload");
  }
  /**
   * Reboot to Qualcomm Emergency Download (EDL) Mode.
   *
   * Only works on some Qualcomm devices.
   */
  qualcommEdlMode() {
    return this.reboot("edl");
  }
  powerOff() {
    return this.adb.subprocess.noneProtocol.spawnWaitText(["reboot", "-p"]);
  }
  powerButton(longPress2 = false) {
    const args = ["input", "keyevent"];
    if (longPress2) {
      args.push("--longpress");
    }
    args.push("POWER");
    return this.adb.subprocess.noneProtocol.spawnWaitText(args);
  }
  /**
   * Reboot to Samsung Odin download mode.
   *
   * Only works on Samsung devices.
   */
  samsungOdin() {
    return this.reboot("download");
  }
};

// node_modules/@yume-chan/adb/esm/utils/array-buffer.js
function toLocalUint8Array(value) {
  if (value.buffer instanceof ArrayBuffer) {
    return value;
  }
  const copy = new Uint8Array(value.length);
  copy.set(value);
  return copy;
}

// node_modules/@yume-chan/adb/esm/utils/auto-reset-event.js
var AutoResetEvent = class {
  #set;
  #queue = [];
  constructor(initialSet = false) {
    this.#set = initialSet;
  }
  wait() {
    if (!this.#set) {
      this.#set = true;
      if (this.#queue.length === 0) {
        return Promise.resolve();
      }
    }
    const resolver = new PromiseResolver();
    this.#queue.push(resolver);
    return resolver.promise;
  }
  notifyOne() {
    if (this.#queue.length !== 0) {
      this.#queue.pop().resolve();
    } else {
      this.#set = false;
    }
  }
  dispose() {
    for (const item of this.#queue) {
      item.reject(new Error("The AutoResetEvent has been disposed"));
    }
    this.#queue.length = 0;
  }
};

// node_modules/@yume-chan/adb/esm/utils/base64.js
var [charToIndex, indexToChar, paddingChar] = /* @__PURE__ */ (() => {
  const charToIndex2 = [];
  const indexToChar2 = [];
  const paddingChar2 = "=".charCodeAt(0);
  function addRange(start, end) {
    const charCodeStart = start.charCodeAt(0);
    const charCodeEnd = end.charCodeAt(0);
    for (let charCode = charCodeStart; charCode <= charCodeEnd; charCode += 1) {
      charToIndex2[charCode] = indexToChar2.length;
      indexToChar2.push(charCode);
    }
  }
  addRange("A", "Z");
  addRange("a", "z");
  addRange("0", "9");
  addRange("+", "+");
  addRange("/", "/");
  return [charToIndex2, indexToChar2, paddingChar2];
})();
function calculateBase64EncodedLength(inputLength) {
  const remainder = inputLength % 3;
  const paddingLength = remainder !== 0 ? 3 - remainder : 0;
  return [(inputLength + paddingLength) / 3 * 4, paddingLength];
}
function encodeBase64(input, output) {
  const [outputLength, paddingLength] = calculateBase64EncodedLength(input.length);
  if (!output) {
    output = new Uint8Array(outputLength);
    encodeForward(input, output, paddingLength);
    return output;
  } else {
    if (output.length < outputLength) {
      throw new TypeError("output buffer is too small");
    }
    output = output.subarray(0, outputLength);
    if (input.buffer !== output.buffer) {
      encodeForward(input, output, paddingLength);
    } else if (output.byteOffset + output.length - (paddingLength + 1) <= input.byteOffset + input.length) {
      encodeForward(input, output, paddingLength);
    } else if (output.byteOffset >= input.byteOffset - 1) {
      encodeBackward(input, output, paddingLength);
    } else {
      throw new TypeError("input and output cannot overlap");
    }
    return outputLength;
  }
}
function encodeForward(input, output, paddingLength) {
  let inputIndex = 0;
  let outputIndex = 0;
  while (inputIndex < input.length - 2) {
    const x = input[inputIndex];
    inputIndex += 1;
    const y = input[inputIndex];
    inputIndex += 1;
    const z = input[inputIndex];
    inputIndex += 1;
    output[outputIndex] = indexToChar[x >> 2];
    outputIndex += 1;
    output[outputIndex] = indexToChar[(x & 3) << 4 | y >> 4];
    outputIndex += 1;
    output[outputIndex] = indexToChar[(y & 15) << 2 | z >> 6];
    outputIndex += 1;
    output[outputIndex] = indexToChar[z & 63];
    outputIndex += 1;
  }
  if (paddingLength === 2) {
    const x = input[inputIndex];
    output[outputIndex] = indexToChar[x >> 2];
    outputIndex += 1;
    output[outputIndex] = indexToChar[(x & 3) << 4];
    outputIndex += 1;
    output[outputIndex] = paddingChar;
    outputIndex += 1;
    output[outputIndex] = paddingChar;
  } else if (paddingLength === 1) {
    const x = input[inputIndex];
    inputIndex += 1;
    const y = input[inputIndex];
    output[outputIndex] = indexToChar[x >> 2];
    outputIndex += 1;
    output[outputIndex] = indexToChar[(x & 3) << 4 | y >> 4];
    outputIndex += 1;
    output[outputIndex] = indexToChar[(y & 15) << 2];
    outputIndex += 1;
    output[outputIndex] = paddingChar;
  }
}
function encodeBackward(input, output, paddingLength) {
  let inputIndex = input.length - 1;
  let outputIndex = output.length - 1;
  if (paddingLength === 2) {
    const x = input[inputIndex];
    inputIndex -= 1;
    output[outputIndex] = paddingChar;
    outputIndex -= 1;
    output[outputIndex] = paddingChar;
    outputIndex -= 1;
    output[outputIndex] = indexToChar[(x & 3) << 4];
    outputIndex -= 1;
    output[outputIndex] = indexToChar[x >> 2];
    outputIndex -= 1;
  } else if (paddingLength === 1) {
    const y = input[inputIndex];
    inputIndex -= 1;
    const x = input[inputIndex];
    inputIndex -= 1;
    output[outputIndex] = paddingChar;
    outputIndex -= 1;
    output[outputIndex] = indexToChar[(y & 15) << 2];
    outputIndex -= 1;
    output[outputIndex] = indexToChar[(x & 3) << 4 | y >> 4];
    outputIndex -= 1;
    output[outputIndex] = indexToChar[x >> 2];
    outputIndex -= 1;
  }
  while (inputIndex >= 0) {
    const z = input[inputIndex];
    inputIndex -= 1;
    const y = input[inputIndex];
    inputIndex -= 1;
    const x = input[inputIndex];
    inputIndex -= 1;
    output[outputIndex] = indexToChar[z & 63];
    outputIndex -= 1;
    output[outputIndex] = indexToChar[(y & 15) << 2 | z >> 6];
    outputIndex -= 1;
    output[outputIndex] = indexToChar[(x & 3) << 4 | y >> 4];
    outputIndex -= 1;
    output[outputIndex] = indexToChar[x >> 2];
    outputIndex -= 1;
  }
}

// node_modules/@yume-chan/adb/esm/utils/hex.js
function hexCharToNumber(char) {
  if (char < 48) {
    throw new TypeError(`Invalid hex char ${char}`);
  }
  if (char < 58) {
    return char - 48;
  }
  if (char < 65) {
    throw new TypeError(`Invalid hex char ${char}`);
  }
  if (char < 71) {
    return char - 55;
  }
  if (char < 97) {
    throw new TypeError(`Invalid hex char ${char}`);
  }
  if (char < 103) {
    return char - 87;
  }
  throw new TypeError(`Invalid hex char ${char}`);
}
function hexToNumber(data) {
  let result = 0;
  for (let i = 0; i < data.length; i += 1) {
    result = result << 4 | hexCharToNumber(data[i]);
  }
  return result;
}

// node_modules/@yume-chan/adb/esm/utils/no-op.js
var NOOP2 = /* @__NO_SIDE_EFFECTS__ */ () => {
};
function unreachable(...args) {
  throw new Error("Unreachable. Arguments:\n" + args.join("\n"));
}

// node_modules/@yume-chan/adb/esm/utils/sequence-equal.js
function sequenceEqual(a, b) {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

// node_modules/@yume-chan/adb/esm/commands/reverse.js
var AdbReverseStringResponse = struct({
  length: string(4),
  content: string({
    field: "length",
    convert(value) {
      return Number.parseInt(value, 16);
    },
    back(value) {
      return value.toString(16).padStart(4, "0");
    }
  })
}, { littleEndian: true });
var AdbReverseError = class extends Error {
  constructor(message) {
    super(message);
  }
};
var AdbReverseNotSupportedError = class extends AdbReverseError {
  constructor() {
    super("ADB reverse tunnel is not supported on this device when connected wirelessly.");
  }
};
var AdbReverseErrorResponse = extend(AdbReverseStringResponse, {}, {
  postDeserialize(value) {
    if (value.content === "more than one device/emulator") {
      throw new AdbReverseNotSupportedError();
    } else {
      throw new AdbReverseError(value.content);
    }
  }
});
function decimalToNumber(buffer2) {
  let value = 0;
  for (const byte of buffer2) {
    if (byte < 48 || byte > 57) {
      return value;
    }
    value = value * 10 + byte - 48;
  }
  return value;
}
var OKAY = encodeUtf8("OKAY");
var AdbReverseService = class extends AdbServiceBase {
  #deviceAddressToLocalAddress = /* @__PURE__ */ new Map();
  async createBufferedStream(service) {
    const socket = await this.adb.createSocket(service);
    return new BufferedReadableStream(socket.readable);
  }
  async sendRequest(service) {
    const stream = await this.createBufferedStream(service);
    const response = await stream.readExactly(4);
    if (!sequenceEqual(response, OKAY)) {
      await AdbReverseErrorResponse.deserialize(stream);
    }
    return stream;
  }
  /**
   * Get a list of all reverse port forwarding on the device.
   */
  async list() {
    const stream = await this.createBufferedStream("reverse:list-forward");
    const response = await AdbReverseStringResponse.deserialize(stream);
    return response.content.split("\n").filter((line) => !!line).map((line) => {
      const [deviceSerial, localName, remoteName] = line.split(" ");
      return { deviceSerial, localName, remoteName };
    });
  }
  /**
   * Add a reverse port forwarding for a program that already listens on a port.
   */
  async addExternal(deviceAddress, localAddress) {
    const stream = await this.sendRequest(`reverse:forward:${deviceAddress};${localAddress}`);
    if (deviceAddress.startsWith("tcp:")) {
      const position = stream.position;
      try {
        const length = hexToNumber(await stream.readExactly(4));
        const port = decimalToNumber(await stream.readExactly(length));
        deviceAddress = `tcp:${port}`;
      } catch (e) {
        if (e instanceof ExactReadableEndedError && stream.position === position) {
        } else {
          throw e;
        }
      }
    }
    return deviceAddress;
  }
  /**
   * Add a reverse port forwarding.
   */
  async add(deviceAddress, handler, localAddress) {
    localAddress = await this.adb.transport.addReverseTunnel(handler, localAddress);
    try {
      deviceAddress = await this.addExternal(deviceAddress, localAddress);
      this.#deviceAddressToLocalAddress.set(deviceAddress, localAddress);
      return deviceAddress;
    } catch (e) {
      await this.adb.transport.removeReverseTunnel(localAddress);
      throw e;
    }
  }
  /**
   * Remove a reverse port forwarding.
   */
  async remove(deviceAddress) {
    const localAddress = this.#deviceAddressToLocalAddress.get(deviceAddress);
    if (localAddress) {
      await this.adb.transport.removeReverseTunnel(localAddress);
    }
    await this.sendRequest(`reverse:killforward:${deviceAddress}`);
  }
  /**
   * Remove all reverse port forwarding, including the ones added by other programs.
   */
  async removeAll() {
    await this.adb.transport.clearReverseTunnels();
    this.#deviceAddressToLocalAddress.clear();
    await this.sendRequest(`reverse:killforward-all`);
  }
};

// node_modules/@yume-chan/adb/esm/commands/subprocess/none/process.js
var AdbNoneProtocolProcessImpl = class {
  #socket;
  get stdin() {
    return this.#socket.writable;
  }
  get output() {
    return this.#socket.readable;
  }
  #exited;
  get exited() {
    return this.#exited;
  }
  constructor(socket, signal) {
    this.#socket = socket;
    if (signal) {
      const exited = new PromiseResolver();
      this.#socket.closed.then(() => exited.resolve(void 0), (e) => exited.reject(e));
      signal.addEventListener("abort", () => {
        exited.reject(signal.reason);
        this.#socket.close();
      });
      this.#exited = exited.promise;
    } else {
      this.#exited = this.#socket.closed;
    }
  }
  kill() {
    return this.#socket.close();
  }
};

// node_modules/@yume-chan/adb/esm/commands/subprocess/none/pty.js
var AdbNoneProtocolPtyProcess = class {
  #socket;
  #writer;
  #input;
  get input() {
    return this.#input;
  }
  get output() {
    return this.#socket.readable;
  }
  get exited() {
    return this.#socket.closed;
  }
  constructor(socket) {
    this.#socket = socket;
    this.#writer = this.#socket.writable.getWriter();
    this.#input = new maybe_consumable_exports.WritableStream({
      write: (chunk) => this.#writer.write(chunk)
    });
  }
  sigint() {
    return this.#writer.write(new Uint8Array([3]));
  }
  kill() {
    return this.#socket.close();
  }
};

// node_modules/@yume-chan/adb/esm/commands/subprocess/utils.js
function escapeArg(s) {
  let result = "";
  result += `'`;
  let base = 0;
  while (true) {
    const found = s.indexOf(`'`, base);
    if (found === -1) {
      result += s.substring(base);
      break;
    }
    result += s.substring(base, found);
    result += String.raw`'\''`;
    base = found + 1;
  }
  result += `'`;
  return result;
}
function splitCommand(command) {
  const result = [];
  let quote;
  let isEscaped = false;
  let start = 0;
  for (let i = 0, len = command.length; i < len; i += 1) {
    if (isEscaped) {
      isEscaped = false;
      continue;
    }
    const char = command.charAt(i);
    switch (char) {
      case " ":
        if (!quote && i !== start) {
          result.push(command.substring(start, i));
          start = i + 1;
        }
        break;
      case "'":
      case '"':
        if (!quote) {
          quote = char;
        } else if (char === quote) {
          quote = void 0;
        }
        break;
      case "\\":
        isEscaped = true;
        break;
    }
  }
  if (start < command.length) {
    result.push(command.substring(start));
  }
  return result;
}

// node_modules/@yume-chan/adb/esm/commands/subprocess/none/spawner.js
var AdbNoneProtocolSpawner = class {
  #spawn;
  constructor(spawn) {
    this.#spawn = spawn;
  }
  spawn(command, signal) {
    signal?.throwIfAborted();
    if (typeof command === "string") {
      command = splitCommand(command);
    }
    return this.#spawn(command, signal);
  }
  async spawnWait(command) {
    const process = await this.spawn(command);
    return await process.output.pipeThrough(new ConcatBufferStream());
  }
  async spawnWaitText(command) {
    const process = await this.spawn(command);
    return await process.output.pipeThrough(new TextDecoderStream()).pipeThrough(new ConcatStringStream());
  }
};

// node_modules/@yume-chan/adb/esm/commands/subprocess/none/service.js
var AdbNoneProtocolSubprocessService = class extends AdbNoneProtocolSpawner {
  #adb;
  get adb() {
    return this.#adb;
  }
  constructor(adb) {
    super(async (command, signal) => {
      const socket = await this.#adb.createSocket(`exec:${command.join(" ")}`);
      if (signal?.aborted) {
        await socket.close();
        throw signal.reason;
      }
      return new AdbNoneProtocolProcessImpl(socket, signal);
    });
    this.#adb = adb;
  }
  async pty(command) {
    if (command === void 0) {
      command = "";
    } else if (Array.isArray(command)) {
      command = command.join(" ");
    }
    return new AdbNoneProtocolPtyProcess(
      // https://github.com/microsoft/typescript/issues/17002
      await this.#adb.createSocket(`shell:${command}`)
    );
  }
};

// node_modules/@yume-chan/adb/esm/features.js
var AdbFeature = {
  ShellV2: "shell_v2",
  Cmd: "cmd",
  StatV2: "stat_v2",
  ListV2: "ls_v2",
  FixedPushMkdir: "fixed_push_mkdir",
  Abb: "abb",
  AbbExec: "abb_exec",
  SendReceiveV2: "sendrecv_v2",
  DelayedAck: "delayed_ack"
};

// node_modules/@yume-chan/adb/esm/commands/subprocess/shell/shared.js
var AdbShellProtocolId = {
  Stdin: 0,
  Stdout: 1,
  Stderr: 2,
  Exit: 3,
  CloseStdin: 4,
  WindowSizeChange: 5
};
var AdbShellProtocolPacket = struct({
  id: u8(),
  data: buffer(u32)
}, { littleEndian: true });

// node_modules/@yume-chan/adb/esm/commands/subprocess/shell/process.js
var AdbShellProtocolProcessImpl = class {
  #socket;
  #writer;
  #stdin;
  get stdin() {
    return this.#stdin;
  }
  #stdout;
  get stdout() {
    return this.#stdout;
  }
  #stderr;
  get stderr() {
    return this.#stderr;
  }
  #exited;
  get exited() {
    return this.#exited;
  }
  constructor(socket, signal) {
    this.#socket = socket;
    let stdoutController;
    let stderrController;
    this.#stdout = new PushReadableStream((controller) => {
      stdoutController = controller;
    });
    this.#stderr = new PushReadableStream((controller) => {
      stderrController = controller;
    });
    const exited = new PromiseResolver();
    this.#exited = exited.promise;
    socket.readable.pipeThrough(new StructDeserializeStream(AdbShellProtocolPacket)).pipeTo(new WritableStream({
      write: async (chunk) => {
        switch (chunk.id) {
          case AdbShellProtocolId.Exit:
            exited.resolve(chunk.data[0]);
            break;
          case AdbShellProtocolId.Stdout:
            await stdoutController.enqueue(chunk.data);
            break;
          case AdbShellProtocolId.Stderr:
            await stderrController.enqueue(chunk.data);
            break;
          default:
            break;
        }
      }
    })).then(() => {
      stdoutController.close();
      stderrController.close();
      exited.reject(new Error("Socket ended without exit message"));
    }, (e) => {
      stdoutController.error(e);
      stderrController.error(e);
      exited.reject(e);
    });
    if (signal) {
      signal.addEventListener("abort", () => {
        exited.reject(signal.reason);
        this.#socket.close();
      });
    }
    this.#writer = this.#socket.writable.getWriter();
    this.#stdin = new maybe_consumable_exports.WritableStream({
      write: async (chunk) => {
        await this.#writer.write(AdbShellProtocolPacket.serialize({
          id: AdbShellProtocolId.Stdin,
          data: chunk
        }));
      },
      close: () => (
        // Only shell protocol + raw mode supports closing stdin
        this.#writer.write(AdbShellProtocolPacket.serialize({
          id: AdbShellProtocolId.CloseStdin,
          data: EmptyUint8Array
        }))
      )
    });
  }
  kill() {
    return this.#socket.close();
  }
};

// node_modules/@yume-chan/adb/esm/commands/subprocess/shell/pty.js
var AdbShellProtocolPtyProcess = class {
  #socket;
  #writer;
  #input;
  get input() {
    return this.#input;
  }
  #stdout;
  get output() {
    return this.#stdout;
  }
  #exited = new PromiseResolver();
  get exited() {
    return this.#exited.promise;
  }
  constructor(socket) {
    this.#socket = socket;
    let stdoutController;
    this.#stdout = new PushReadableStream((controller) => {
      stdoutController = controller;
    });
    socket.readable.pipeThrough(new StructDeserializeStream(AdbShellProtocolPacket)).pipeTo(new WritableStream({
      write: async (chunk) => {
        switch (chunk.id) {
          case AdbShellProtocolId.Exit:
            this.#exited.resolve(chunk.data[0]);
            break;
          case AdbShellProtocolId.Stdout:
            await stdoutController.enqueue(chunk.data);
            break;
        }
      }
    })).then(() => {
      stdoutController.close();
      this.#exited.reject(new Error("Socket ended without exit message"));
    }, (e) => {
      stdoutController.error(e);
      this.#exited.reject(e);
    });
    this.#writer = this.#socket.writable.getWriter();
    this.#input = new maybe_consumable_exports.WritableStream({
      write: (chunk) => this.#writeStdin(chunk)
    });
  }
  #writeStdin(chunk) {
    return this.#writer.write(AdbShellProtocolPacket.serialize({
      id: AdbShellProtocolId.Stdin,
      data: chunk
    }));
  }
  async resize(rows, cols) {
    await this.#writer.write(AdbShellProtocolPacket.serialize({
      id: AdbShellProtocolId.WindowSizeChange,
      // The "correct" format is `${rows}x${cols},${x_pixels}x${y_pixels}`
      // However, according to https://linux.die.net/man/4/tty_ioctl
      // `x_pixels` and `y_pixels` are unused, so always sending `0` should be fine.
      data: encodeUtf8(`${rows}x${cols},0x0\0`)
    }));
  }
  sigint() {
    return this.#writeStdin(new Uint8Array([3]));
  }
  kill() {
    return this.#socket.close();
  }
};

// node_modules/@yume-chan/adb/esm/commands/subprocess/shell/spawner.js
var AdbShellProtocolSpawner = class {
  #spawn;
  constructor(spawn) {
    this.#spawn = spawn;
  }
  spawn(command, signal) {
    signal?.throwIfAborted();
    if (typeof command === "string") {
      command = splitCommand(command);
    }
    return this.#spawn(command, signal);
  }
  async spawnWait(command) {
    const process = await this.spawn(command);
    const [stdout, stderr, exitCode] = await Promise.all([
      process.stdout.pipeThrough(new ConcatBufferStream()),
      process.stderr.pipeThrough(new ConcatBufferStream()),
      process.exited
    ]);
    return { stdout, stderr, exitCode };
  }
  async spawnWaitText(command) {
    const process = await this.spawn(command);
    const [stdout, stderr, exitCode] = await Promise.all([
      process.stdout.pipeThrough(new TextDecoderStream()).pipeThrough(new ConcatStringStream()),
      process.stderr.pipeThrough(new TextDecoderStream()).pipeThrough(new ConcatStringStream()),
      process.exited
    ]);
    return { stdout, stderr, exitCode };
  }
};

// node_modules/@yume-chan/adb/esm/commands/subprocess/shell/service.js
var AdbShellProtocolSubprocessService = class extends AdbShellProtocolSpawner {
  #adb;
  get adb() {
    return this.#adb;
  }
  get isSupported() {
    return this.#adb.canUseFeature(AdbFeature.ShellV2);
  }
  constructor(adb) {
    super(async (command, signal) => {
      const socket = await this.#adb.createSocket(`shell,v2,raw:${command.join(" ")}`);
      if (signal?.aborted) {
        await socket.close();
        throw signal.reason;
      }
      return new AdbShellProtocolProcessImpl(socket, signal);
    });
    this.#adb = adb;
  }
  async pty(options) {
    let service = "shell,v2,pty";
    if (options?.terminalType) {
      service += `,TERM=` + options.terminalType;
    }
    service += ":";
    if (options) {
      if (typeof options.command === "string") {
        service += options.command;
      } else if (Array.isArray(options.command)) {
        service += options.command.join(" ");
      }
    }
    return new AdbShellProtocolPtyProcess(await this.#adb.createSocket(service));
  }
};

// node_modules/@yume-chan/adb/esm/commands/subprocess/service.js
var AdbSubprocessService = class {
  #adb;
  get adb() {
    return this.#adb;
  }
  #noneProtocol;
  get noneProtocol() {
    return this.#noneProtocol;
  }
  #shellProtocol;
  get shellProtocol() {
    return this.#shellProtocol;
  }
  constructor(adb) {
    this.#adb = adb;
    this.#noneProtocol = new AdbNoneProtocolSubprocessService(adb);
    if (adb.canUseFeature(AdbFeature.ShellV2)) {
      this.#shellProtocol = new AdbShellProtocolSubprocessService(adb);
    }
  }
};

// node_modules/@yume-chan/adb/esm/commands/sync/response.js
function encodeAsciiUnchecked(value) {
  const result = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i += 1) {
    result[i] = value.charCodeAt(i);
  }
  return result;
}
// @__NO_SIDE_EFFECTS__
function adbSyncEncodeId(value) {
  const buffer2 = encodeAsciiUnchecked(value);
  return getUint32LittleEndian(buffer2, 0);
}
var AdbSyncResponseId = {
  Entry: /* @__PURE__ */ adbSyncEncodeId("DENT"),
  Entry2: /* @__PURE__ */ adbSyncEncodeId("DNT2"),
  Lstat: /* @__PURE__ */ adbSyncEncodeId("STAT"),
  Stat: /* @__PURE__ */ adbSyncEncodeId("STA2"),
  Lstat2: /* @__PURE__ */ adbSyncEncodeId("LST2"),
  Done: /* @__PURE__ */ adbSyncEncodeId("DONE"),
  Data: /* @__PURE__ */ adbSyncEncodeId("DATA"),
  Ok: /* @__PURE__ */ adbSyncEncodeId("OKAY"),
  Fail: /* @__PURE__ */ adbSyncEncodeId("FAIL")
};
var AdbSyncError = class extends Error {
};
var AdbSyncFailResponse = struct({ message: string(u32) }, {
  littleEndian: true,
  postDeserialize(value) {
    throw new AdbSyncError(value.message);
  }
});
async function adbSyncReadResponse(stream, id, type) {
  if (typeof id === "string") {
    id = /* @__PURE__ */ adbSyncEncodeId(id);
  }
  const buffer2 = await stream.readExactly(4);
  switch (getUint32LittleEndian(buffer2, 0)) {
    case AdbSyncResponseId.Fail:
      await AdbSyncFailResponse.deserialize(stream);
      throw new Error("Unreachable");
    case id:
      return await type.deserialize(stream);
    default:
      throw new Error(`Expected '${id}', but got '${decodeUtf8(buffer2)}'`);
  }
}
async function* adbSyncReadResponses(stream, id, type) {
  if (typeof id === "string") {
    id = /* @__PURE__ */ adbSyncEncodeId(id);
  }
  while (true) {
    const buffer2 = await stream.readExactly(4);
    switch (getUint32LittleEndian(buffer2, 0)) {
      case AdbSyncResponseId.Fail:
        await AdbSyncFailResponse.deserialize(stream);
        unreachable();
      case AdbSyncResponseId.Done:
        await stream.readExactly(type.size);
        return;
      case id:
        yield await type.deserialize(stream);
        break;
      default:
        throw new Error(`Expected '${id}' or '${AdbSyncResponseId.Done}', but got '${decodeUtf8(buffer2)}'`);
    }
  }
}

// node_modules/@yume-chan/adb/esm/commands/sync/request.js
var AdbSyncRequestId = {
  List: adbSyncEncodeId("LIST"),
  ListV2: adbSyncEncodeId("LIS2"),
  Send: adbSyncEncodeId("SEND"),
  SendV2: adbSyncEncodeId("SND2"),
  Lstat: adbSyncEncodeId("STAT"),
  Stat: adbSyncEncodeId("STA2"),
  LstatV2: adbSyncEncodeId("LST2"),
  Data: adbSyncEncodeId("DATA"),
  Done: adbSyncEncodeId("DONE"),
  Receive: adbSyncEncodeId("RECV")
};
var AdbSyncNumberRequest = struct({ id: u32, arg: u32 }, { littleEndian: true });
async function adbSyncWriteRequest(writable, id, value) {
  if (typeof id === "string") {
    id = adbSyncEncodeId(id);
  }
  if (typeof value === "number") {
    await writable.write(AdbSyncNumberRequest.serialize({ id, arg: value }));
    return;
  }
  if (typeof value === "string") {
    value = encodeUtf8(value);
  }
  await writable.write(AdbSyncNumberRequest.serialize({ id, arg: value.length }));
  await writable.write(value);
}

// node_modules/@yume-chan/adb/esm/commands/sync/stat.js
var LinuxFileType = {
  Directory: 4,
  File: 8,
  Link: 10
};
var AdbSyncLstatResponse = struct({ mode: u32, size: u32, mtime: u32 }, {
  littleEndian: true,
  extra: {
    get type() {
      return this.mode >> 12;
    },
    get permission() {
      return this.mode & 4095;
    }
  },
  postDeserialize(value) {
    if (value.mode === 0 && value.size === 0 && value.mtime === 0) {
      throw new Error("lstat error");
    }
    return value;
  }
});
var AdbSyncStatErrorCode = {
  SUCCESS: 0,
  EACCES: 13,
  EEXIST: 17,
  EFAULT: 14,
  EFBIG: 27,
  EINTR: 4,
  EINVAL: 22,
  EIO: 5,
  EISDIR: 21,
  ELOOP: 40,
  EMFILE: 24,
  ENAMETOOLONG: 36,
  ENFILE: 23,
  ENOENT: 2,
  ENOMEM: 12,
  ENOSPC: 28,
  ENOTDIR: 20,
  EOVERFLOW: 75,
  EPERM: 1,
  EROFS: 30,
  ETXTBSY: 26
};
var AdbSyncStatErrorName = /* @__PURE__ */ (() => Object.fromEntries(Object.entries(AdbSyncStatErrorCode).map(([key, value]) => [
  value,
  key
])))();
var AdbSyncStatResponse = struct({
  error: u32(),
  dev: u64,
  ino: u64,
  mode: u32,
  nlink: u32,
  uid: u32,
  gid: u32,
  size: u64,
  atime: u64,
  mtime: u64,
  ctime: u64
}, {
  littleEndian: true,
  extra: {
    get type() {
      return this.mode >> 12;
    },
    get permission() {
      return this.mode & 4095;
    }
  },
  postDeserialize(value) {
    if (value.error) {
      throw new Error(AdbSyncStatErrorName[value.error]);
    }
    return value;
  }
});
async function adbSyncLstat(socket, path, v2) {
  const locked = await socket.lock();
  try {
    if (v2) {
      await adbSyncWriteRequest(locked, AdbSyncRequestId.LstatV2, path);
      return await adbSyncReadResponse(locked, AdbSyncResponseId.Lstat2, AdbSyncStatResponse);
    } else {
      await adbSyncWriteRequest(locked, AdbSyncRequestId.Lstat, path);
      const response = await adbSyncReadResponse(locked, AdbSyncResponseId.Lstat, AdbSyncLstatResponse);
      return {
        mode: response.mode,
        // Convert to `BigInt` to make it compatible with `AdbSyncStatResponse`
        size: BigInt(response.size),
        mtime: BigInt(response.mtime),
        get type() {
          return response.type;
        },
        get permission() {
          return response.permission;
        }
      };
    }
  } finally {
    locked.release();
  }
}
async function adbSyncStat(socket, path) {
  const locked = await socket.lock();
  try {
    await adbSyncWriteRequest(locked, AdbSyncRequestId.Stat, path);
    return await adbSyncReadResponse(locked, AdbSyncResponseId.Stat, AdbSyncStatResponse);
  } finally {
    locked.release();
  }
}

// node_modules/@yume-chan/adb/esm/commands/sync/list.js
var AdbSyncEntryResponse = extend(AdbSyncLstatResponse, {
  name: string(u32)
});
var AdbSyncEntry2Response = extend(AdbSyncStatResponse, {
  name: string(u32)
});
async function* adbSyncOpenDirV2(socket, path) {
  const locked = await socket.lock();
  try {
    await adbSyncWriteRequest(locked, AdbSyncRequestId.ListV2, path);
    for await (const item of adbSyncReadResponses(locked, AdbSyncResponseId.Entry2, AdbSyncEntry2Response)) {
      if (item.error !== AdbSyncStatErrorCode.SUCCESS) {
        continue;
      }
      yield item;
    }
  } finally {
    locked.release();
  }
}
async function* adbSyncOpenDirV1(socket, path) {
  const locked = await socket.lock();
  try {
    await adbSyncWriteRequest(locked, AdbSyncRequestId.List, path);
    for await (const item of adbSyncReadResponses(locked, AdbSyncResponseId.Entry, AdbSyncEntryResponse)) {
      yield item;
    }
  } finally {
    locked.release();
  }
}
async function* adbSyncOpenDir(socket, path, v2) {
  if (v2) {
    yield* adbSyncOpenDirV2(socket, path);
  } else {
    for await (const item of adbSyncOpenDirV1(socket, path)) {
      yield {
        mode: item.mode,
        size: BigInt(item.size),
        mtime: BigInt(item.mtime),
        get type() {
          return item.type;
        },
        get permission() {
          return item.permission;
        },
        name: item.name
      };
    }
  }
}

// node_modules/@yume-chan/adb/esm/commands/sync/pull.js
var AdbSyncDataResponse = struct({ data: buffer(u32) }, { littleEndian: true });
async function* adbSyncPullGenerator(socket, path) {
  const locked = await socket.lock();
  let done = false;
  try {
    await adbSyncWriteRequest(locked, AdbSyncRequestId.Receive, path);
    for await (const packet of adbSyncReadResponses(locked, AdbSyncResponseId.Data, AdbSyncDataResponse)) {
      yield packet.data;
    }
    done = true;
  } catch (e) {
    done = true;
    throw e;
  } finally {
    if (!done) {
      for await (const packet of adbSyncReadResponses(locked, AdbSyncResponseId.Data, AdbSyncDataResponse)) {
        void packet;
      }
    }
    locked.release();
  }
}
function adbSyncPull(socket, path) {
  return ReadableStream.from(adbSyncPullGenerator(socket, path));
}

// node_modules/@yume-chan/adb/esm/commands/sync/push.js
var ADB_SYNC_MAX_PACKET_SIZE = 64 * 1024;
var AdbSyncOkResponse = struct({ unused: u32 }, { littleEndian: true });
async function pipeFileData(locked, file, packetSize, mtime) {
  const abortController = new AbortController();
  file.pipeThrough(new DistributionStream(packetSize, true)).pipeTo(new maybe_consumable_exports.WritableStream({
    write(chunk) {
      return adbSyncWriteRequest(locked, AdbSyncRequestId.Data, chunk);
    }
  }), { signal: abortController.signal }).then(async () => {
    await adbSyncWriteRequest(locked, AdbSyncRequestId.Done, mtime);
    await locked.flush();
  }, NOOP2);
  await adbSyncReadResponse(locked, AdbSyncResponseId.Ok, AdbSyncOkResponse).catch((e) => {
    abortController.abort();
    throw e;
  });
}
async function adbSyncPushV1({ socket, filename, file, type = LinuxFileType.File, permission = 438, mtime = Date.now() / 1e3 | 0, packetSize = ADB_SYNC_MAX_PACKET_SIZE }) {
  const locked = await socket.lock();
  try {
    const mode = type << 12 | permission;
    const pathAndMode = `${filename},${mode.toString()}`;
    await adbSyncWriteRequest(locked, AdbSyncRequestId.Send, pathAndMode);
    await pipeFileData(locked, file, packetSize, mtime);
  } finally {
    locked.release();
  }
}
var AdbSyncSendV2Flags = {
  None: 0,
  Brotli: 1,
  /**
   * 2
   */
  Lz4: 1 << 1,
  /**
   * 4
   */
  Zstd: 1 << 2,
  DryRun: 2147483648
};
var AdbSyncSendV2Request = struct({ id: u32, mode: u32, flags: u32() }, { littleEndian: true });
async function adbSyncPushV2({ socket, filename, file, type = LinuxFileType.File, permission = 438, mtime = Date.now() / 1e3 | 0, packetSize = ADB_SYNC_MAX_PACKET_SIZE, dryRun = false }) {
  const locked = await socket.lock();
  try {
    await adbSyncWriteRequest(locked, AdbSyncRequestId.SendV2, filename);
    const mode = type << 12 | permission;
    let flags = AdbSyncSendV2Flags.None;
    if (dryRun) {
      flags |= AdbSyncSendV2Flags.DryRun;
    }
    await locked.write(AdbSyncSendV2Request.serialize({
      id: AdbSyncRequestId.SendV2,
      mode,
      flags
    }));
    await pipeFileData(locked, file, packetSize, mtime);
  } finally {
    locked.release();
  }
}
function adbSyncPush(options) {
  if (options.v2) {
    return adbSyncPushV2(options);
  }
  if (options.dryRun) {
    throw new Error("dryRun is not supported in v1");
  }
  return adbSyncPushV1(options);
}

// node_modules/@yume-chan/adb/esm/commands/sync/socket.js
var AdbSyncSocketLocked = class {
  #writer;
  #readable;
  #socketLock;
  #writeLock = new AutoResetEvent();
  #combiner;
  get position() {
    return this.#readable.position;
  }
  constructor(writer, readable, bufferSize, lock) {
    this.#writer = writer;
    this.#readable = readable;
    this.#socketLock = lock;
    this.#combiner = new BufferCombiner(bufferSize);
  }
  #write(buffer2) {
    return Consumable.WritableStream.write(this.#writer, buffer2);
  }
  async flush() {
    try {
      await this.#writeLock.wait();
      const buffer2 = this.#combiner.flush();
      if (buffer2) {
        await this.#write(buffer2);
      }
    } finally {
      this.#writeLock.notifyOne();
    }
  }
  async write(data) {
    try {
      await this.#writeLock.wait();
      for (const buffer2 of this.#combiner.push(data)) {
        await this.#write(buffer2);
      }
    } finally {
      this.#writeLock.notifyOne();
    }
  }
  async readExactly(length) {
    await this.flush();
    return await this.#readable.readExactly(length);
  }
  release() {
    this.#combiner.flush();
    this.#socketLock.notifyOne();
  }
  async close() {
    await this.#readable.cancel();
  }
};
var AdbSyncSocket = class {
  #lock = new AutoResetEvent();
  #socket;
  #locked;
  constructor(socket, bufferSize) {
    this.#socket = socket;
    this.#locked = new AdbSyncSocketLocked(socket.writable.getWriter(), new BufferedReadableStream(socket.readable), bufferSize, this.#lock);
  }
  async lock() {
    await this.#lock.wait();
    return this.#locked;
  }
  async close() {
    await this.#locked.close();
    await this.#socket.close();
  }
};

// node_modules/@yume-chan/adb/esm/commands/sync/sync.js
function dirname(path) {
  const end = path.lastIndexOf("/");
  if (end === -1) {
    throw new Error(`Invalid path`);
  }
  if (end === 0) {
    return "/";
  }
  return path.substring(0, end);
}
var AdbSync = class {
  _adb;
  _socket;
  #supportsStat;
  #supportsListV2;
  #fixedPushMkdir;
  #supportsSendReceiveV2;
  #needPushMkdirWorkaround;
  get supportsStat() {
    return this.#supportsStat;
  }
  get supportsListV2() {
    return this.#supportsListV2;
  }
  get fixedPushMkdir() {
    return this.#fixedPushMkdir;
  }
  get supportsSendReceiveV2() {
    return this.#supportsSendReceiveV2;
  }
  get needPushMkdirWorkaround() {
    return this.#needPushMkdirWorkaround;
  }
  constructor(adb, socket) {
    this._adb = adb;
    this._socket = new AdbSyncSocket(socket, adb.maxPayloadSize);
    this.#supportsStat = adb.canUseFeature(AdbFeature.StatV2);
    this.#supportsListV2 = adb.canUseFeature(AdbFeature.ListV2);
    this.#fixedPushMkdir = adb.canUseFeature(AdbFeature.FixedPushMkdir);
    this.#supportsSendReceiveV2 = adb.canUseFeature(AdbFeature.SendReceiveV2);
    this.#needPushMkdirWorkaround = this._adb.canUseFeature(AdbFeature.ShellV2) && !this.fixedPushMkdir;
  }
  /**
   * Gets information of a file or folder.
   *
   * If `path` points to a symbolic link, the returned information is about the link itself (with `type` being `LinuxFileType.Link`).
   */
  async lstat(path) {
    return await adbSyncLstat(this._socket, path, this.#supportsStat);
  }
  /**
   * Gets the information of a file or folder.
   *
   * If `path` points to a symbolic link, it will be resolved and the returned information is about the target (with `type` being `LinuxFileType.File` or `LinuxFileType.Directory`).
   */
  async stat(path) {
    if (!this.#supportsStat) {
      throw new Error("Not supported");
    }
    return await adbSyncStat(this._socket, path);
  }
  /**
   * Checks if `path` is a directory, or a symbolic link to a directory.
   *
   * This uses `lstat` internally, thus works on all Android versions.
   */
  async isDirectory(path) {
    try {
      await this.lstat(path + "/");
      return true;
    } catch {
      return false;
    }
  }
  opendir(path) {
    return adbSyncOpenDir(this._socket, path, this.supportsListV2);
  }
  async readdir(path) {
    const results = [];
    for await (const entry of this.opendir(path)) {
      results.push(entry);
    }
    return results;
  }
  /**
   * Reads the content of a file on device.
   *
   * @param filename The full path of the file on device to read.
   * @returns A `ReadableStream` that contains the file content.
   */
  read(filename) {
    return adbSyncPull(this._socket, filename);
  }
  /**
   * Writes a file on device. If the file name already exists, it will be overwritten.
   *
   * @param options The content and options of the file to write.
   */
  async write(options) {
    if (this.needPushMkdirWorkaround) {
      await this._adb.subprocess.noneProtocol.spawnWait([
        "mkdir",
        "-p",
        escapeArg(dirname(options.filename))
      ]);
    }
    await adbSyncPush({
      v2: this.supportsSendReceiveV2,
      socket: this._socket,
      ...options
    });
  }
  lockSocket() {
    return this._socket.lock();
  }
  dispose() {
    return this._socket.close();
  }
};

// node_modules/@yume-chan/adb/esm/commands/tcpip.js
function parsePort(value) {
  if (!value || value === "0") {
    return void 0;
  }
  return Number.parseInt(value, 10);
}
var AdbTcpIpService = class extends AdbServiceBase {
  async getListenAddresses() {
    const serviceListenAddresses = await this.adb.getProp("service.adb.listen_addrs");
    const servicePort = await this.adb.getProp("service.adb.tcp.port");
    const persistPort = await this.adb.getProp("persist.adb.tcp.port");
    return {
      serviceListenAddresses: serviceListenAddresses != "" ? serviceListenAddresses.split(",") : [],
      servicePort: parsePort(servicePort),
      persistPort: parsePort(persistPort)
    };
  }
  async setPort(port) {
    if (port <= 0) {
      throw new TypeError(`Invalid port ${port}`);
    }
    const output = await this.adb.createSocketAndWait(`tcpip:${port}`);
    if (output !== `restarting in TCP mode port: ${port}
`) {
      throw new Error(output);
    }
    return output;
  }
  async disable() {
    const output = await this.adb.createSocketAndWait("usb:");
    if (output !== "restarting in USB mode\n") {
      throw new Error(output);
    }
    return output;
  }
};

// node_modules/@yume-chan/adb/esm/adb.js
var Adb = class {
  #transport;
  get transport() {
    return this.#transport;
  }
  get serial() {
    return this.#transport.serial;
  }
  get maxPayloadSize() {
    return this.#transport.maxPayloadSize;
  }
  get banner() {
    return this.#transport.banner;
  }
  get disconnected() {
    return this.#transport.disconnected;
  }
  get clientFeatures() {
    return this.#transport.clientFeatures;
  }
  get deviceFeatures() {
    return this.banner.features;
  }
  subprocess;
  power;
  reverse;
  tcpip;
  constructor(transport) {
    this.#transport = transport;
    this.subprocess = new AdbSubprocessService(this);
    this.power = new AdbPower(this);
    this.reverse = new AdbReverseService(this);
    this.tcpip = new AdbTcpIpService(this);
  }
  canUseFeature(feature) {
    return this.clientFeatures.includes(feature) && this.deviceFeatures.includes(feature);
  }
  /**
   * Creates a new ADB Socket to the specified service or socket address.
   */
  async createSocket(service) {
    return this.#transport.connect(service);
  }
  async createSocketAndWait(service) {
    const socket = await this.createSocket(service);
    return await socket.readable.pipeThrough(new TextDecoderStream()).pipeThrough(new ConcatStringStream());
  }
  getProp(key) {
    return this.subprocess.noneProtocol.spawnWaitText(["getprop", key]).then((output) => output.trim());
  }
  rm(filenames, options) {
    const args = ["rm"];
    if (options?.recursive) {
      args.push("-r");
    }
    if (options?.force) {
      args.push("-f");
    }
    if (Array.isArray(filenames)) {
      for (const filename of filenames) {
        args.push(escapeArg(filename));
      }
    } else {
      args.push(escapeArg(filenames));
    }
    args.push("</dev/null");
    return this.subprocess.noneProtocol.spawnWaitText(args);
  }
  async sync() {
    const socket = await this.createSocket("sync:");
    return new AdbSync(this, socket);
  }
  async framebuffer() {
    return framebuffer(this);
  }
  async close() {
    await this.#transport.close();
  }
};

// node_modules/@yume-chan/adb/esm/banner.js
var AdbBannerKey = {
  Product: "ro.product.name",
  Model: "ro.product.model",
  Device: "ro.product.device",
  Features: "features"
};
var AdbBanner = class _AdbBanner {
  static parse(banner2) {
    let state;
    let product;
    let model;
    let device;
    let features = [];
    const pieces = banner2.split("::");
    if (pieces.length > 1) {
      state = pieces[0].trim() || void 0;
      const props = pieces[1];
      for (const prop of props.split(";")) {
        if (!prop) {
          continue;
        }
        const keyValue = prop.split("=");
        if (keyValue.length !== 2) {
          continue;
        }
        const [key, value] = keyValue;
        switch (key) {
          case AdbBannerKey.Product:
            product = value;
            break;
          case AdbBannerKey.Model:
            model = value;
            break;
          case AdbBannerKey.Device:
            device = value;
            break;
          case AdbBannerKey.Features:
            features = value.split(",");
            break;
        }
      }
    }
    return new _AdbBanner(state, product, model, device, features);
  }
  #state;
  get state() {
    return this.#state;
  }
  #product;
  get product() {
    return this.#product;
  }
  #model;
  get model() {
    return this.#model;
  }
  #device;
  get device() {
    return this.#device;
  }
  #features = [];
  get features() {
    return this.#features;
  }
  // eslint-disable-next-line @typescript-eslint/max-params
  constructor(state, product, model, device, features) {
    this.#state = state;
    this.#product = product;
    this.#model = model;
    this.#device = device;
    this.#features = features;
  }
};

// node_modules/@yume-chan/adb/esm/daemon/crypto.js
function getBigUint(array, byteOffset, length) {
  let result = 0n;
  for (let j = 0; j < length % 8; j += 1) {
    result = result << 8n | BigInt(array[byteOffset + j]);
  }
  for (let i = byteOffset + length % 8; i < byteOffset + length; i += 8) {
    result <<= 64n;
    const value = getUint64BigEndian(array, i);
    result |= value;
  }
  return result;
}
function setBigUint(array, byteOffset, length, value, littleEndian) {
  if (littleEndian) {
    while (value > 0n) {
      setInt64LittleEndian(array, byteOffset, value);
      byteOffset += 8;
      value >>= 64n;
    }
  } else {
    let position = byteOffset + length - 8;
    while (value > 0n) {
      setInt64BigEndian(array, position, value);
      position -= 8;
      value >>= 64n;
    }
  }
}
function derHeader(data, offset) {
  offset = offset + 1;
  let length = data[offset];
  offset += 1;
  if (length & 128) {
    const lengthBytes = length & 127;
    length = 0;
    for (let i = 0; i < lengthBytes; i += 1) {
      length = length << 8 | data[offset];
      offset += 1;
    }
  }
  return { offset, length };
}
function rsaParsePrivateKey(key) {
  let offset = derHeader(key, 0).offset;
  let header = derHeader(key, offset);
  offset = header.offset + header.length;
  header = derHeader(key, offset);
  offset = header.offset + header.length;
  offset = derHeader(key, offset).offset;
  offset = derHeader(key, offset).offset;
  header = derHeader(key, offset);
  offset = header.offset + header.length;
  const nHeader = derHeader(key, offset);
  offset = nHeader.offset + nHeader.length;
  const eHeader = derHeader(key, offset);
  offset = eHeader.offset + eHeader.length;
  const dHeader = derHeader(key, offset);
  const n = getBigUint(key, nHeader.offset, nHeader.length);
  const d = getBigUint(key, dHeader.offset, dHeader.length);
  return [n, d];
}
function nonNegativeMod(m, d) {
  const r = m % d;
  if (r > 0) {
    return r;
  }
  return r + (d > 0 ? d : -d);
}
function modInverse(a, m) {
  a = nonNegativeMod(a, m);
  if (!a || m < 2) {
    return NaN;
  }
  const s = [];
  let b = m;
  while (b) {
    [a, b] = [b, a % b];
    s.push({ a, b });
  }
  if (a !== 1) {
    return NaN;
  }
  let x = 1;
  let y = 0;
  for (let i = s.length - 2; i >= 0; i -= 1) {
    [x, y] = [y, x - y * Math.floor(s[i].a / s[i].b)];
  }
  return nonNegativeMod(y, m);
}
var ModulusLengthInBytes = 2048 / 8;
var ModulusLengthInWords = ModulusLengthInBytes / 4;
function adbGetPublicKeySize() {
  return 4 + 4 + ModulusLengthInBytes + ModulusLengthInBytes + 4;
}
function adbGeneratePublicKey(privateKey, output) {
  let outputType;
  const outputLength = adbGetPublicKeySize();
  if (!output) {
    output = new Uint8Array(outputLength);
    outputType = "Uint8Array";
  } else {
    if (output.length < outputLength) {
      throw new TypeError("output buffer is too small");
    }
    outputType = "number";
  }
  const outputView = new DataView(output.buffer, output.byteOffset, output.length);
  let outputOffset = 0;
  outputView.setUint32(outputOffset, ModulusLengthInWords, true);
  outputOffset += 4;
  const [n] = rsaParsePrivateKey(privateKey);
  const n0inv = -modInverse(Number(n % 2n ** 32n), 2 ** 32);
  outputView.setInt32(outputOffset, n0inv, true);
  outputOffset += 4;
  setBigUint(output, outputOffset, ModulusLengthInBytes, n, true);
  outputOffset += ModulusLengthInBytes;
  const rr = 2n ** 4096n % n;
  setBigUint(output, outputOffset, ModulusLengthInBytes, rr, true);
  outputOffset += ModulusLengthInBytes;
  outputView.setUint32(outputOffset, 65537, true);
  if (outputType === "Uint8Array") {
    return output;
  } else {
    return outputLength;
  }
}
function powMod(base, exponent, modulus) {
  if (modulus === 1n) {
    return 0n;
  }
  let r = 1n;
  base = base % modulus;
  while (exponent > 0n) {
    if (BigInt.asUintN(1, exponent) === 1n) {
      r = r * base % modulus;
    }
    base = base * base % modulus;
    exponent >>= 1n;
  }
  return r;
}
var SHA1_DIGEST_LENGTH = 20;
var ASN1_SEQUENCE = 48;
var ASN1_OCTET_STRING = 4;
var ASN1_NULL = 5;
var ASN1_OID = 6;
var SHA1_DIGEST_INFO = new Uint8Array([
  ASN1_SEQUENCE,
  13 + SHA1_DIGEST_LENGTH,
  ASN1_SEQUENCE,
  9,
  // SHA-1 (1 3 14 3 2 26)
  ASN1_OID,
  5,
  1 * 40 + 3,
  14,
  3,
  2,
  26,
  ASN1_NULL,
  0,
  ASN1_OCTET_STRING,
  SHA1_DIGEST_LENGTH
]);
function rsaSign(privateKey, data) {
  const [n, d] = rsaParsePrivateKey(privateKey);
  const padded = new Uint8Array(256);
  let index = 0;
  padded[index] = 0;
  index += 1;
  padded[index] = 1;
  index += 1;
  const fillLength = padded.length - SHA1_DIGEST_INFO.length - data.length - 1;
  while (index < fillLength) {
    padded[index] = 255;
    index += 1;
  }
  padded[index] = 0;
  index += 1;
  padded.set(SHA1_DIGEST_INFO, index);
  index += SHA1_DIGEST_INFO.length;
  padded.set(data, index);
  const signature = powMod(getBigUint(padded, 0, padded.length), d, n);
  setBigUint(padded, 0, padded.length, signature, false);
  return padded;
}

// node_modules/@yume-chan/adb/esm/daemon/packet.js
var AdbCommand = {
  Auth: 1213486401,
  // 'AUTH'
  Close: 1163086915,
  // 'CLSE'
  Connect: 1314410051,
  // 'CNXN'
  Okay: 1497451343,
  // 'OKAY'
  Open: 1313165391,
  // 'OPEN'
  Write: 1163154007
  // 'WRTE'
};
var AdbPacketHeader = struct({
  command: u32,
  arg0: u32,
  arg1: u32,
  payloadLength: u32,
  checksum: u32,
  magic: s32
}, { littleEndian: true });
var AdbPacket = extend(AdbPacketHeader, {
  payload: buffer("payloadLength")
});
function calculateChecksum(payload) {
  return payload.reduce((result, item) => result + item, 0);
}
var AdbPacketSerializeStream = class extends TransformStream {
  constructor() {
    const headerBuffer = new Uint8Array(AdbPacketHeader.size);
    super({
      transform: async (chunk, controller) => {
        await chunk.tryConsume(async (chunk2) => {
          const init = chunk2;
          init.payloadLength = init.payload.length;
          AdbPacketHeader.serialize(init, headerBuffer);
          await Consumable.ReadableStream.enqueue(controller, headerBuffer);
          if (init.payloadLength) {
            await Consumable.ReadableStream.enqueue(controller, init.payload);
          }
        });
      }
    });
  }
};

// node_modules/@yume-chan/adb/esm/daemon/auth.js
var AdbAuthType = {
  Token: 1,
  Signature: 2,
  PublicKey: 3
};
var AdbSignatureAuthenticator = async function* (credentialStore, getNextRequest) {
  for await (const key of credentialStore.iterateKeys()) {
    const packet = await getNextRequest();
    if (packet.arg0 !== AdbAuthType.Token) {
      return;
    }
    const signature = rsaSign(key.buffer, packet.payload);
    yield {
      command: AdbCommand.Auth,
      arg0: AdbAuthType.Signature,
      arg1: 0,
      payload: signature
    };
  }
};
var AdbPublicKeyAuthenticator = async function* (credentialStore, getNextRequest) {
  const packet = await getNextRequest();
  if (packet.arg0 !== AdbAuthType.Token) {
    return;
  }
  let privateKey;
  for await (const key of credentialStore.iterateKeys()) {
    privateKey = key;
    break;
  }
  if (!privateKey) {
    privateKey = await credentialStore.generateKey();
  }
  const publicKeyLength = adbGetPublicKeySize();
  const [publicKeyBase64Length] = calculateBase64EncodedLength(publicKeyLength);
  const nameBuffer = privateKey.name?.length ? encodeUtf8(privateKey.name) : EmptyUint8Array;
  const publicKeyBuffer = new Uint8Array(publicKeyBase64Length + (nameBuffer.length ? nameBuffer.length + 1 : 0) + // Space character + name
  1);
  adbGeneratePublicKey(privateKey.buffer, publicKeyBuffer);
  encodeBase64(publicKeyBuffer.subarray(0, publicKeyLength), publicKeyBuffer);
  if (nameBuffer.length) {
    publicKeyBuffer[publicKeyBase64Length] = 32;
    publicKeyBuffer.set(nameBuffer, publicKeyBase64Length + 1);
  }
  yield {
    command: AdbCommand.Auth,
    arg0: AdbAuthType.PublicKey,
    arg1: 0,
    payload: publicKeyBuffer
  };
};
var ADB_DEFAULT_AUTHENTICATORS = [
  AdbSignatureAuthenticator,
  AdbPublicKeyAuthenticator
];
var AdbAuthenticationProcessor = class {
  authenticators;
  #credentialStore;
  #pendingRequest = new PromiseResolver();
  #iterator;
  constructor(authenticators, credentialStore) {
    this.authenticators = authenticators;
    this.#credentialStore = credentialStore;
  }
  #getNextRequest = () => {
    return this.#pendingRequest.promise;
  };
  async *#invokeAuthenticator() {
    for (const authenticator of this.authenticators) {
      for await (const packet of authenticator(this.#credentialStore, this.#getNextRequest)) {
        this.#pendingRequest = new PromiseResolver();
        yield packet;
      }
    }
  }
  async process(packet) {
    if (!this.#iterator) {
      this.#iterator = this.#invokeAuthenticator();
    }
    this.#pendingRequest.resolve(packet);
    const result = await this.#iterator.next();
    if (result.done) {
      throw new Error("No authenticator can handle the request");
    }
    return result.value;
  }
  dispose() {
    void this.#iterator?.return?.();
  }
};

// node_modules/@yume-chan/adb/esm/daemon/socket.js
var AdbDaemonSocketController = class {
  #dispatcher;
  localId;
  remoteId;
  localCreated;
  service;
  #readable;
  #readableController;
  get readable() {
    return this.#readable;
  }
  #writableController;
  writable;
  #closed = false;
  #closedPromise = new PromiseResolver();
  get closed() {
    return this.#closedPromise.promise;
  }
  #socket;
  get socket() {
    return this.#socket;
  }
  #availableWriteBytesChanged;
  /**
   * When delayed ack is disabled, returns `Infinity` if the socket is ready to write
   * (exactly one packet can be written no matter how large it is), or `-1` if the socket
   * is waiting for ack message.
   *
   * When delayed ack is enabled, returns a non-negative finite number indicates the number of
   * bytes that can be written to the socket before waiting for ack message.
   */
  #availableWriteBytes = 0;
  constructor(options) {
    this.#dispatcher = options.dispatcher;
    this.localId = options.localId;
    this.remoteId = options.remoteId;
    this.localCreated = options.localCreated;
    this.service = options.service;
    this.#readable = new PushReadableStream((controller) => {
      this.#readableController = controller;
    });
    this.writable = new maybe_consumable_exports.WritableStream({
      start: (controller) => {
        this.#writableController = controller;
        controller.signal.addEventListener("abort", () => {
          this.#availableWriteBytesChanged?.reject(controller.signal.reason);
        });
      },
      write: async (data) => {
        const size = data.length;
        const chunkSize = this.#dispatcher.options.maxPayloadSize;
        for (let start = 0, end = chunkSize; start < size; start = end, end += chunkSize) {
          const chunk = data.subarray(start, end);
          await this.#writeChunk(chunk);
        }
      }
    });
    this.#socket = new AdbDaemonSocket(this);
    this.#availableWriteBytes = options.availableWriteBytes;
  }
  async #writeChunk(data) {
    const length = data.length;
    while (this.#availableWriteBytes < length) {
      const resolver = new PromiseResolver();
      this.#availableWriteBytesChanged = resolver;
      await resolver.promise;
    }
    if (this.#availableWriteBytes === Infinity) {
      this.#availableWriteBytes = -1;
    } else {
      this.#availableWriteBytes -= length;
    }
    await this.#dispatcher.sendPacket(AdbCommand.Write, this.localId, this.remoteId, data);
  }
  async enqueue(data) {
    await this.#readableController.enqueue(data);
  }
  ack(bytes) {
    this.#availableWriteBytes += bytes;
    this.#availableWriteBytesChanged?.resolve();
  }
  async close() {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#availableWriteBytesChanged?.reject(new Error("Socket closed"));
    try {
      this.#writableController.error(new Error("Socket closed"));
    } catch {
    }
    await this.#dispatcher.sendPacket(AdbCommand.Close, this.localId, this.remoteId, EmptyUint8Array);
  }
  dispose() {
    this.#readableController.close();
    this.#closedPromise.resolve(void 0);
  }
};
var AdbDaemonSocket = class {
  #controller;
  get localId() {
    return this.#controller.localId;
  }
  get remoteId() {
    return this.#controller.remoteId;
  }
  get localCreated() {
    return this.#controller.localCreated;
  }
  get service() {
    return this.#controller.service;
  }
  get readable() {
    return this.#controller.readable;
  }
  get writable() {
    return this.#controller.writable;
  }
  get closed() {
    return this.#controller.closed;
  }
  constructor(controller) {
    this.#controller = controller;
  }
  close() {
    return this.#controller.close();
  }
};

// node_modules/@yume-chan/adb/esm/daemon/dispatcher.js
var AdbPacketDispatcher = class {
  // ADB socket id starts from 1
  // (0 means open failed)
  #initializers = new AsyncOperationManager(1);
  /**
   * Socket local ID to the socket controller.
   */
  #sockets = /* @__PURE__ */ new Map();
  #writer;
  options;
  #closed = false;
  #disconnected = new PromiseResolver();
  get disconnected() {
    return this.#disconnected.promise;
  }
  #incomingSocketHandlers = /* @__PURE__ */ new Map();
  #readAbortController = new AbortController();
  constructor(connection, options) {
    this.options = options;
    if (this.options.initialDelayedAckBytes < 0) {
      this.options.initialDelayedAckBytes = 0;
    }
    connection.readable.pipeTo(new WritableStream({
      write: async (packet, controller) => {
        switch (packet.command) {
          case AdbCommand.Close:
            await this.#handleClose(packet);
            break;
          case AdbCommand.Okay:
            this.#handleOkay(packet);
            break;
          case AdbCommand.Open:
            await this.#handleOpen(packet);
            break;
          case AdbCommand.Write:
            this.#handleWrite(packet).catch((e) => {
              controller.error(e);
            });
            break;
          default:
            throw new Error(`Unknown command: ${packet.command.toString(16)}`);
        }
      }
    }), {
      preventCancel: options.preserveConnection ?? false,
      signal: this.#readAbortController.signal
    }).then(() => {
      this.#dispose();
    }, (e) => {
      if (!this.#closed) {
        this.#disconnected.reject(e);
      }
      this.#dispose();
    });
    this.#writer = connection.writable.getWriter();
  }
  async #handleClose(packet) {
    if (packet.arg0 === 0 && this.#initializers.reject(packet.arg1, new Error("Socket open failed"))) {
      return;
    }
    const socket = this.#sockets.get(packet.arg1);
    if (socket) {
      await socket.close();
      socket.dispose();
      this.#sockets.delete(packet.arg1);
      return;
    }
  }
  #handleOkay(packet) {
    let ackBytes;
    if (this.options.initialDelayedAckBytes !== 0) {
      if (packet.payload.length !== 4) {
        throw new Error("Invalid OKAY packet. Payload size should be 4");
      }
      ackBytes = getUint32LittleEndian(packet.payload, 0);
    } else {
      if (packet.payload.length !== 0) {
        throw new Error("Invalid OKAY packet. Payload size should be 0");
      }
      ackBytes = Infinity;
    }
    if (this.#initializers.resolve(packet.arg1, {
      remoteId: packet.arg0,
      availableWriteBytes: ackBytes
    })) {
      return;
    }
    const socket = this.#sockets.get(packet.arg1);
    if (socket) {
      socket.ack(ackBytes);
      return;
    }
    void this.sendPacket(AdbCommand.Close, packet.arg1, packet.arg0, EmptyUint8Array);
  }
  #sendOkay(localId, remoteId, ackBytes) {
    let payload;
    if (this.options.initialDelayedAckBytes !== 0) {
      payload = new Uint8Array(4);
      setUint32LittleEndian(payload, 0, ackBytes);
    } else {
      payload = EmptyUint8Array;
    }
    return this.sendPacket(AdbCommand.Okay, localId, remoteId, payload);
  }
  async #handleOpen(packet) {
    const [localId] = this.#initializers.add();
    this.#initializers.resolve(localId, void 0);
    const remoteId = packet.arg0;
    let availableWriteBytes = packet.arg1;
    let service = decodeUtf8(packet.payload);
    if (service.endsWith("\0")) {
      service = service.substring(0, service.length - 1);
    }
    if (this.options.initialDelayedAckBytes === 0) {
      if (availableWriteBytes !== 0) {
        throw new Error("Invalid OPEN packet. arg1 should be 0");
      }
      availableWriteBytes = Infinity;
    } else {
      if (availableWriteBytes === 0) {
        throw new Error("Invalid OPEN packet. arg1 should be greater than 0");
      }
    }
    const handler = this.#incomingSocketHandlers.get(service);
    if (!handler) {
      await this.sendPacket(AdbCommand.Close, 0, remoteId, EmptyUint8Array);
      return;
    }
    const controller = new AdbDaemonSocketController({
      dispatcher: this,
      localId,
      remoteId,
      localCreated: false,
      service,
      availableWriteBytes
    });
    try {
      await handler(controller.socket);
      this.#sockets.set(localId, controller);
      await this.#sendOkay(localId, remoteId, this.options.initialDelayedAckBytes);
    } catch {
      await this.sendPacket(AdbCommand.Close, 0, remoteId, EmptyUint8Array);
    }
  }
  async #handleWrite(packet) {
    const socket = this.#sockets.get(packet.arg1);
    if (!socket) {
      throw new Error(`Unknown local socket id: ${packet.arg1}`);
    }
    let handled = false;
    const promises = [
      (async () => {
        await socket.enqueue(packet.payload);
        await this.#sendOkay(packet.arg1, packet.arg0, packet.payload.length);
        handled = true;
      })()
    ];
    if (this.options.readTimeLimit) {
      promises.push((async () => {
        await delay(this.options.readTimeLimit);
        if (!handled) {
          throw new Error(`readable of \`${socket.service}\` has stalled for ${this.options.readTimeLimit} milliseconds`);
        }
      })());
    }
    await Promise.race(promises);
  }
  async createSocket(service) {
    if (this.options.appendNullToServiceString) {
      service += "\0";
    }
    const [localId, initializer] = this.#initializers.add();
    await this.sendPacket(AdbCommand.Open, localId, this.options.initialDelayedAckBytes, service);
    const { remoteId, availableWriteBytes } = await initializer;
    const controller = new AdbDaemonSocketController({
      dispatcher: this,
      localId,
      remoteId,
      localCreated: true,
      service,
      availableWriteBytes
    });
    this.#sockets.set(localId, controller);
    return controller.socket;
  }
  addReverseTunnel(service, handler) {
    this.#incomingSocketHandlers.set(service, handler);
  }
  removeReverseTunnel(address) {
    this.#incomingSocketHandlers.delete(address);
  }
  clearReverseTunnels() {
    this.#incomingSocketHandlers.clear();
  }
  async sendPacket(command, arg0, arg1, payload) {
    if (typeof payload === "string") {
      payload = encodeUtf8(payload);
    }
    if (payload.length > this.options.maxPayloadSize) {
      throw new TypeError("payload too large");
    }
    await Consumable.WritableStream.write(this.#writer, {
      command,
      arg0,
      arg1,
      payload,
      checksum: this.options.calculateChecksum ? calculateChecksum(payload) : 0,
      magic: command ^ 4294967295
    });
  }
  async close() {
    await Promise.all(Array.from(this.#sockets.values(), (socket) => socket.close()));
    this.#closed = true;
    this.#readAbortController.abort();
    if (this.options.preserveConnection) {
      this.#writer.releaseLock();
    } else {
      await this.#writer.close();
    }
  }
  #dispose() {
    for (const socket of this.#sockets.values()) {
      socket.dispose();
    }
    this.#disconnected.resolve();
  }
};

// node_modules/@yume-chan/adb/esm/daemon/transport.js
var ADB_DAEMON_VERSION_OMIT_CHECKSUM = 16777217;
var ADB_DAEMON_DEFAULT_FEATURES = /* @__PURE__ */ (() => [
  AdbFeature.ShellV2,
  AdbFeature.Cmd,
  AdbFeature.StatV2,
  AdbFeature.ListV2,
  AdbFeature.FixedPushMkdir,
  "apex",
  AdbFeature.Abb,
  // only tells the client the symlink timestamp issue in `adb push --sync` has been fixed.
  // No special handling required.
  "fixed_push_symlink_timestamp",
  AdbFeature.AbbExec,
  "remount_shell",
  "track_app",
  AdbFeature.SendReceiveV2,
  "sendrecv_v2_brotli",
  "sendrecv_v2_lz4",
  "sendrecv_v2_zstd",
  "sendrecv_v2_dry_run_send",
  AdbFeature.DelayedAck
])();
var ADB_DAEMON_DEFAULT_INITIAL_PAYLOAD_SIZE = 32 * 1024 * 1024;
var AdbDaemonTransport = class _AdbDaemonTransport {
  /**
   * Authenticate with the ADB Daemon and create a new transport.
   */
  static async authenticate({ serial, connection, credentialStore, authenticators = ADB_DEFAULT_AUTHENTICATORS, features = ADB_DAEMON_DEFAULT_FEATURES, initialDelayedAckBytes = ADB_DAEMON_DEFAULT_INITIAL_PAYLOAD_SIZE, ...options }) {
    let version = 16777217;
    let maxPayloadSize = 1024 * 1024;
    const resolver = new PromiseResolver();
    const authProcessor = new AdbAuthenticationProcessor(authenticators, credentialStore);
    const abortController = new AbortController();
    const pipe = connection.readable.pipeTo(new WritableStream({
      async write(packet) {
        switch (packet.command) {
          case AdbCommand.Connect:
            version = Math.min(version, packet.arg0);
            maxPayloadSize = Math.min(maxPayloadSize, packet.arg1);
            resolver.resolve(decodeUtf8(packet.payload));
            break;
          case AdbCommand.Auth: {
            const response = await authProcessor.process(packet);
            await sendPacket(response);
            break;
          }
          default:
            break;
        }
      }
    }), {
      // Don't cancel the source ReadableStream on AbortSignal abort.
      preventCancel: true,
      signal: abortController.signal
    }).then(() => {
      resolver.reject(new Error("Connection closed unexpectedly"));
    }, (e) => {
      resolver.reject(e);
    });
    const writer = connection.writable.getWriter();
    async function sendPacket(init) {
      init.checksum = calculateChecksum(init.payload);
      init.magic = init.command ^ 4294967295;
      await Consumable.WritableStream.write(writer, init);
    }
    const actualFeatures = features.slice();
    if (initialDelayedAckBytes <= 0) {
      const index = features.indexOf(AdbFeature.DelayedAck);
      if (index !== -1) {
        actualFeatures.splice(index, 1);
      }
    }
    let banner2;
    try {
      await sendPacket({
        command: AdbCommand.Connect,
        arg0: version,
        arg1: maxPayloadSize,
        // The terminating `;` is required in formal definition
        // But ADB daemon (all versions) can still work without it
        payload: encodeUtf8(`host::features=${actualFeatures.join(",")}`)
      });
      banner2 = await resolver.promise;
    } finally {
      abortController.abort();
      writer.releaseLock();
      await pipe;
    }
    return new _AdbDaemonTransport({
      serial,
      connection,
      version,
      maxPayloadSize,
      banner: banner2,
      features: actualFeatures,
      initialDelayedAckBytes,
      ...options
    });
  }
  #connection;
  get connection() {
    return this.#connection;
  }
  #dispatcher;
  #serial;
  get serial() {
    return this.#serial;
  }
  #protocolVersion;
  get protocolVersion() {
    return this.#protocolVersion;
  }
  get maxPayloadSize() {
    return this.#dispatcher.options.maxPayloadSize;
  }
  #banner;
  get banner() {
    return this.#banner;
  }
  get disconnected() {
    return this.#dispatcher.disconnected;
  }
  #clientFeatures;
  get clientFeatures() {
    return this.#clientFeatures;
  }
  constructor({ serial, connection, version, banner: banner2, features = ADB_DAEMON_DEFAULT_FEATURES, initialDelayedAckBytes, ...options }) {
    this.#serial = serial;
    this.#connection = connection;
    this.#banner = AdbBanner.parse(banner2);
    this.#clientFeatures = features;
    if (features.includes(AdbFeature.DelayedAck)) {
      if (initialDelayedAckBytes <= 0) {
        throw new TypeError("`initialDelayedAckBytes` must be greater than 0 when DelayedAck feature is enabled.");
      }
      if (!this.#banner.features.includes(AdbFeature.DelayedAck)) {
        initialDelayedAckBytes = 0;
      }
    } else {
      initialDelayedAckBytes = 0;
    }
    let calculateChecksum2;
    let appendNullToServiceString;
    if (version >= ADB_DAEMON_VERSION_OMIT_CHECKSUM) {
      calculateChecksum2 = false;
      appendNullToServiceString = false;
    } else {
      calculateChecksum2 = true;
      appendNullToServiceString = true;
    }
    this.#dispatcher = new AdbPacketDispatcher(connection, {
      calculateChecksum: calculateChecksum2,
      appendNullToServiceString,
      initialDelayedAckBytes,
      ...options
    });
    this.#protocolVersion = version;
  }
  connect(service) {
    return this.#dispatcher.createSocket(service);
  }
  addReverseTunnel(handler, address) {
    if (!address) {
      const id = Math.random().toString().substring(2);
      address = `localabstract:reverse_${id}`;
    }
    this.#dispatcher.addReverseTunnel(address, handler);
    return address;
  }
  removeReverseTunnel(address) {
    this.#dispatcher.removeReverseTunnel(address);
  }
  clearReverseTunnels() {
    this.#dispatcher.clearReverseTunnels();
  }
  close() {
    return this.#dispatcher.close();
  }
};

// node_modules/@yume-chan/adb/esm/server/observer.js
function unorderedRemove(array, index) {
  if (index < 0 || index >= array.length) {
    return;
  }
  array[index] = array[array.length - 1];
  array.length -= 1;
}

// node_modules/@yume-chan/adb-daemon-webusb/esm/error.js
var DeviceBusyError = class extends Error {
  constructor(cause) {
    super("The device is already in used by another program", {
      cause
    });
  }
};

// node_modules/@yume-chan/adb-daemon-webusb/esm/utils.js
function isErrorName(e, name) {
  return typeof e === "object" && e !== null && "name" in e && e.name === name;
}
function isUsbInterfaceFilter(filter) {
  return filter.classCode !== void 0 && filter.subclassCode !== void 0 && filter.protocolCode !== void 0;
}
function matchUsbInterfaceFilter(alternate, filter) {
  return alternate.interfaceClass === filter.classCode && alternate.interfaceSubclass === filter.subclassCode && alternate.interfaceProtocol === filter.protocolCode;
}
function findUsbInterface(device, filter) {
  for (const configuration of device.configurations) {
    for (const interface_ of configuration.interfaces) {
      for (const alternate of interface_.alternates) {
        if (matchUsbInterfaceFilter(alternate, filter)) {
          return { configuration, interface_, alternate };
        }
      }
    }
  }
  return void 0;
}
function padNumber(value) {
  return value.toString(16).padStart(4, "0");
}
function getSerialNumber(device) {
  if (device.serialNumber) {
    return device.serialNumber;
  }
  return padNumber(device.vendorId) + "x" + padNumber(device.productId);
}
function findUsbEndpoints(endpoints) {
  if (endpoints.length === 0) {
    throw new TypeError("No endpoints given");
  }
  let inEndpoint;
  let outEndpoint;
  for (const endpoint of endpoints) {
    switch (endpoint.direction) {
      case "in":
        inEndpoint = endpoint;
        if (outEndpoint) {
          return { inEndpoint, outEndpoint };
        }
        break;
      case "out":
        outEndpoint = endpoint;
        if (inEndpoint) {
          return { inEndpoint, outEndpoint };
        }
        break;
    }
  }
  if (!inEndpoint) {
    throw new TypeError("No input endpoint found.");
  }
  if (!outEndpoint) {
    throw new TypeError("No output endpoint found.");
  }
  throw new Error("unreachable");
}
function matchFilter(device, filter) {
  if (filter.vendorId !== void 0 && device.vendorId !== filter.vendorId) {
    return false;
  }
  if (filter.productId !== void 0 && device.productId !== filter.productId) {
    return false;
  }
  if (filter.serialNumber !== void 0 && getSerialNumber(device) !== filter.serialNumber) {
    return false;
  }
  if (isUsbInterfaceFilter(filter)) {
    return findUsbInterface(device, filter) || false;
  }
  return true;
}
function matchFilters(device, filters, exclusionFilters) {
  if (exclusionFilters && exclusionFilters.length > 0) {
    if (matchFilters(device, exclusionFilters)) {
      return false;
    }
  }
  for (const filter of filters) {
    const result = matchFilter(device, filter);
    if (result) {
      return result;
    }
  }
  return false;
}

// node_modules/@yume-chan/adb-daemon-webusb/esm/device.js
var AdbDefaultInterfaceFilter = {
  classCode: 255,
  subclassCode: 66,
  protocolCode: 1
};
function mergeDefaultAdbInterfaceFilter(filters) {
  if (!filters || filters.length === 0) {
    return [AdbDefaultInterfaceFilter];
  } else {
    return filters.map((filter) => ({
      ...filter,
      classCode: filter.classCode ?? AdbDefaultInterfaceFilter.classCode,
      subclassCode: filter.subclassCode ?? AdbDefaultInterfaceFilter.subclassCode,
      protocolCode: filter.protocolCode ?? AdbDefaultInterfaceFilter.protocolCode
    }));
  }
}
var AdbDaemonWebUsbConnection = class {
  #device;
  get device() {
    return this.#device;
  }
  #inEndpoint;
  get inEndpoint() {
    return this.#inEndpoint;
  }
  #outEndpoint;
  get outEndpoint() {
    return this.#outEndpoint;
  }
  #readable;
  get readable() {
    return this.#readable;
  }
  #writable;
  get writable() {
    return this.#writable;
  }
  constructor(device, inEndpoint, outEndpoint, usbManager) {
    this.#device = device;
    this.#inEndpoint = inEndpoint;
    this.#outEndpoint = outEndpoint;
    let closed2 = false;
    const duplex = new DuplexStreamFactory({
      close: async () => {
        try {
          closed2 = true;
          await device.raw.close();
        } catch {
        }
      },
      dispose: () => {
        closed2 = true;
        usbManager.removeEventListener("disconnect", handleUsbDisconnect);
      }
    });
    function handleUsbDisconnect(e) {
      if (e.device === device.raw) {
        duplex.dispose().catch(unreachable);
      }
    }
    usbManager.addEventListener("disconnect", handleUsbDisconnect);
    this.#readable = duplex.wrapReadable(new ReadableStream({
      pull: async (controller) => {
        const packet = await this.#transferIn();
        if (packet) {
          controller.enqueue(packet);
        } else {
          controller.close();
        }
      }
    }, { highWaterMark: 0 }));
    const zeroMask = outEndpoint.packetSize - 1;
    this.#writable = pipeFrom(duplex.createWritable(new maybe_consumable_exports.WritableStream({
      write: async (chunk) => {
        try {
          await device.raw.transferOut(outEndpoint.endpointNumber, toLocalUint8Array(chunk));
          if (zeroMask && (chunk.length & zeroMask) === 0) {
            await device.raw.transferOut(outEndpoint.endpointNumber, EmptyUint8Array);
          }
        } catch (e) {
          if (closed2) {
            return;
          }
          throw e;
        }
      }
    })), new AdbPacketSerializeStream());
  }
  async #transferIn() {
    try {
      while (true) {
        const result = await this.#device.raw.transferIn(this.#inEndpoint.endpointNumber, this.#inEndpoint.packetSize);
        if (result.data.byteLength !== 24) {
          continue;
        }
        const buffer2 = new Uint8Array(result.data.buffer);
        const stream = new Uint8ArrayExactReadable(buffer2);
        const packet = AdbPacketHeader.deserialize(stream);
        if (packet.magic !== (packet.command ^ 4294967295)) {
          continue;
        }
        if (packet.payloadLength !== 0) {
          const result2 = await this.#device.raw.transferIn(this.#inEndpoint.endpointNumber, packet.payloadLength);
          packet.payload = new Uint8Array(result2.data.buffer);
        } else {
          packet.payload = EmptyUint8Array;
        }
        return packet;
      }
    } catch (e) {
      if (isErrorName(e, "NetworkError")) {
        await new Promise((resolve) => {
          setTimeout(() => {
            resolve();
          }, 100);
        });
        if (closed) {
          return void 0;
        }
      }
      throw e;
    }
  }
};
var AdbDaemonWebUsbDevice = class _AdbDaemonWebUsbDevice {
  static DeviceBusyError = DeviceBusyError;
  #interface;
  #usbManager;
  #raw;
  get raw() {
    return this.#raw;
  }
  #serial;
  get serial() {
    return this.#serial;
  }
  get name() {
    return this.#raw.productName;
  }
  /**
   * Create a new instance of `AdbDaemonWebUsbConnection` using a specified `USBDevice` instance
   *
   * @param device The `USBDevice` instance obtained elsewhere.
   * @param filters The filters to use when searching for ADB interface. Defaults to {@link ADB_DEFAULT_DEVICE_FILTER}.
   */
  constructor(device, interface_, usbManager) {
    this.#raw = device;
    this.#serial = getSerialNumber(device);
    this.#interface = interface_;
    this.#usbManager = usbManager;
  }
  async #claimInterface() {
    if (!this.#raw.opened) {
      await this.#raw.open();
    }
    const { configuration, interface_, alternate } = this.#interface;
    if (this.#raw.configuration?.configurationValue !== configuration.configurationValue) {
      await this.#raw.selectConfiguration(configuration.configurationValue);
    }
    if (!interface_.claimed) {
      try {
        await this.#raw.claimInterface(interface_.interfaceNumber);
      } catch (e) {
        if (isErrorName(e, "NetworkError")) {
          throw new _AdbDaemonWebUsbDevice.DeviceBusyError(e);
        }
        throw e;
      }
    }
    if (interface_.alternate.alternateSetting !== alternate.alternateSetting) {
      await this.#raw.selectAlternateInterface(interface_.interfaceNumber, alternate.alternateSetting);
    }
    return findUsbEndpoints(alternate.endpoints);
  }
  /**
   * Open the device and create a new connection to the ADB Daemon.
   */
  async connect() {
    const { inEndpoint, outEndpoint } = await this.#claimInterface();
    return new AdbDaemonWebUsbConnection(this, inEndpoint, outEndpoint, this.#usbManager);
  }
};

// node_modules/@yume-chan/adb-daemon-webusb/esm/observer.js
var AdbDaemonWebUsbDeviceObserver = class _AdbDaemonWebUsbDeviceObserver {
  static async create(usb, options = {}) {
    const devices = await usb.getDevices();
    return new _AdbDaemonWebUsbDeviceObserver(usb, devices, options);
  }
  #filters;
  #exclusionFilters;
  #usbManager;
  #onDeviceAdd = new EventEmitter();
  onDeviceAdd = this.#onDeviceAdd.event;
  #onDeviceRemove = new EventEmitter();
  onDeviceRemove = this.#onDeviceRemove.event;
  #onListChange = new StickyEventEmitter();
  onListChange = this.#onListChange.event;
  current = [];
  constructor(usb, initial, options = {}) {
    this.#filters = mergeDefaultAdbInterfaceFilter(options.filters);
    this.#exclusionFilters = options.exclusionFilters;
    this.#usbManager = usb;
    this.current = initial.map((device) => this.#convertDevice(device)).filter((device) => !!device);
    this.#onListChange.fire(this.current);
    this.#usbManager.addEventListener("connect", this.#handleConnect);
    this.#usbManager.addEventListener("disconnect", this.#handleDisconnect);
  }
  #convertDevice(device) {
    const interface_ = matchFilters(device, this.#filters, this.#exclusionFilters);
    if (!interface_) {
      return void 0;
    }
    return new AdbDaemonWebUsbDevice(device, interface_, this.#usbManager);
  }
  #handleConnect = (e) => {
    const device = this.#convertDevice(e.device);
    if (!device) {
      return;
    }
    if (this.current.some((item) => item.raw === device.raw)) {
      return;
    }
    const next = this.current.slice();
    next.push(device);
    this.current = next;
    this.#onDeviceAdd.fire([device]);
    this.#onListChange.fire(this.current);
  };
  #handleDisconnect = (e) => {
    const index = this.current.findIndex((device) => device.raw === e.device);
    if (index !== -1) {
      const device = this.current[index];
      const next = this.current.slice();
      unorderedRemove(next, index);
      this.current = next;
      this.#onDeviceRemove.fire([device]);
      this.#onListChange.fire(this.current);
    }
  };
  stop() {
    this.#usbManager.removeEventListener("connect", this.#handleConnect);
    this.#usbManager.removeEventListener("disconnect", this.#handleDisconnect);
    this.#onDeviceAdd.dispose();
    this.#onDeviceRemove.dispose();
    this.#onListChange.dispose();
  }
};

// node_modules/@yume-chan/adb-daemon-webusb/esm/manager.js
var AdbDaemonWebUsbDeviceManager = class _AdbDaemonWebUsbDeviceManager {
  /**
   * Gets the instance of {@link AdbDaemonWebUsbDeviceManager} using browser WebUSB implementation.
   *
   * May be `undefined` if current runtime does not support WebUSB.
   */
  static BROWSER = /* @__PURE__ */ (() => typeof globalThis.navigator !== "undefined" && globalThis.navigator.usb ? new _AdbDaemonWebUsbDeviceManager(globalThis.navigator.usb) : void 0)();
  #usbManager;
  /**
   * Create a new instance of {@link AdbDaemonWebUsbDeviceManager} using the specified WebUSB implementation.
   * @param usbManager A WebUSB compatible interface.
   */
  constructor(usbManager) {
    this.#usbManager = usbManager;
  }
  /**
   * Call `USB#requestDevice()` to prompt the user to select a device.
   */
  async requestDevice(options = {}) {
    const filters = mergeDefaultAdbInterfaceFilter(options.filters);
    try {
      const device = await this.#usbManager.requestDevice({
        filters,
        exclusionFilters: options.exclusionFilters
      });
      const interface_ = matchFilters(device, filters, options.exclusionFilters);
      if (!interface_) {
        return void 0;
      }
      this.#usbManager.dispatchEvent(new USBConnectionEvent("connect", { device }));
      return new AdbDaemonWebUsbDevice(device, interface_, this.#usbManager);
    } catch (e) {
      if (isErrorName(e, "NotFoundError")) {
        return void 0;
      }
      throw e;
    }
  }
  /**
   * Get all connected and requested devices that match the specified filters.
   */
  async getDevices(options = {}) {
    const filters = mergeDefaultAdbInterfaceFilter(options.filters);
    const devices = await this.#usbManager.getDevices();
    const result = [];
    for (const device of devices) {
      const interface_ = matchFilters(device, filters, options.exclusionFilters);
      if (interface_) {
        result.push(new AdbDaemonWebUsbDevice(device, interface_, this.#usbManager));
      }
    }
    return result;
  }
  trackDevices(options = {}) {
    return AdbDaemonWebUsbDeviceObserver.create(this.#usbManager, options);
  }
};

// node_modules/@yume-chan/adb-credential-web/esm/index.js
function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("Tango", 1);
    request.onerror = () => {
      reject(request.error);
    };
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("Authentication", { autoIncrement: true });
    };
    request.onsuccess = () => {
      const db = request.result;
      resolve(db);
    };
  });
}
async function saveKey(key) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("Authentication", "readwrite");
    const store2 = transaction.objectStore("Authentication");
    const putRequest = store2.add(key);
    putRequest.onerror = () => {
      reject(putRequest.error);
    };
    putRequest.onsuccess = () => {
      resolve();
    };
    transaction.onerror = () => {
      reject(transaction.error);
    };
    transaction.oncomplete = () => {
      db.close();
    };
  });
}
async function getAllKeys() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("Authentication", "readonly");
    const store2 = transaction.objectStore("Authentication");
    const getRequest = store2.getAll();
    getRequest.onerror = () => {
      reject(getRequest.error);
    };
    getRequest.onsuccess = () => {
      resolve(getRequest.result);
    };
    transaction.onerror = () => {
      reject(transaction.error);
    };
    transaction.oncomplete = () => {
      db.close();
    };
  });
}
var AdbWebCredentialStore = class {
  #appName;
  constructor(appName2 = "Tango") {
    this.#appName = appName2;
  }
  /**
   * Generates a RSA private key and store it into LocalStorage.
   *
   * Calling this method multiple times will overwrite the previous key.
   *
   * @returns The private key in PKCS #8 format.
   */
  async generateKey() {
    const { privateKey: cryptoKey } = await crypto.subtle.generateKey({
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      // 65537
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-1"
    }, true, ["sign", "verify"]);
    const privateKey = new Uint8Array(await crypto.subtle.exportKey("pkcs8", cryptoKey));
    await saveKey(privateKey);
    return {
      buffer: privateKey,
      name: `${this.#appName}@${globalThis.location.hostname}`
    };
  }
  /**
   * Yields the stored RSA private key.
   *
   * This method returns a generator, so `for await...of...` loop should be used to read the key.
   */
  async *iterateKeys() {
    for (const key of await getAllKeys()) {
      yield {
        buffer: key,
        name: `${this.#appName}@${globalThis.location.hostname}`
      };
    }
  }
};

// src/adb.js
var manager = AdbDaemonWebUsbDeviceManager.BROWSER;
var store = new AdbWebCredentialStore("Decent tablet setup");
async function findAdbDevice(serial) {
  const devs = await manager.getDevices();
  return devs.find((d) => !serial || d.serial === serial);
}
var Tablet = class _Tablet {
  constructor(adb, serial, log) {
    this.adb = adb;
    this.serial = serial;
    this.log = log;
  }
  // Connect; waits while the tablet shows "Allow USB debugging?" (resolves once it's allowed).
  static async connect(serial, log, { timeoutMs = 18e4 } = {}) {
    const t0 = Date.now();
    let lastErr = "";
    while (Date.now() - t0 < timeoutMs) {
      const d = await findAdbDevice(serial);
      if (d) {
        try {
          const connection = await d.connect();
          const transport = await AdbDaemonTransport.authenticate({ serial: d.serial, connection, credentialStore: store });
          const adb = new Adb(transport);
          const t = new _Tablet(adb, d.serial, log);
          if (await t.sh("echo ok") === "ok") return t;
          lastErr = "adb shell not ready";
          await t.close();
        } catch (e) {
          lastErr = e.message || String(e);
          if (/busy|claim|Unable to claim/i.test(lastErr))
            log("! another program has the tablet's adb (e.g. adb on this computer: run 'adb kill-server')");
        }
      }
      await sleep(2e3);
    }
    throw new Error("adb didn't connect: " + (lastErr || "no tablet with USB debugging on"));
  }
  async close() {
    try {
      await this.adb.close();
    } catch {
    }
  }
  // Shell command output as text, without carriage returns or the trailing newline.
  async sh(cmd) {
    const out = await this.adb.subprocess.noneProtocol.spawnWaitText(cmd);
    return out.replace(/\r/g, "").replace(/\n$/, "");
  }
  // Fire and forget (errors only logged).
  async run(cmd) {
    try {
      await this.sh(cmd);
    } catch (e) {
      this.log(`  (${cmd}: ${e.message})`);
    }
  }
  async push(bytes, path) {
    const sync = await this.adb.sync();
    try {
      await sync.write({
        filename: path,
        file: new ReadableStream({ start(c) {
          c.enqueue(bytes);
          c.close();
        } })
      });
    } finally {
      await sync.dispose();
    }
  }
  async install(bytes, name, flags = "-r") {
    const path = `/data/local/tmp/${name}`;
    await this.push(bytes, path);
    const out = await this.sh(`pm install ${flags} ${path}; rm -f ${path}`);
    return out.trim().split("\n").pop();
  }
  async reboot() {
    try {
      await this.sh("reboot");
    } catch {
    }
    await this.close();
  }
};

// src/clickthrough.js
var BOTTOM_RIGHT = [1708, 1046];
var LANGUAGE = [955, 814];
var LANG_SCROLL = -13;
var ENGLISH_US = [917, 916];
var LANG_OK = [1090, 1116];
var START = [957, 918];
var EULA = [1050, 283];
var PRIVACY = [1051, 480];
var SET_UP_MANUALLY = [1372, 1071];
var WIFI_SKIP_DIALOG = [1145, 1043];
var PROTECT_SKIP_ANYWAY = [1074, 1044];
var GOOGLE_DIAGNOSTICS = [1711, 431];
var SAMSUNG_TICKS = [[1050, 283], [1050, 600], [1051, 824]];
var HOME_BUTTON = [958, 972];
var LEFT_PANE = [220, 640];
var RIGHT_PANE = [1300, 700];
var PANE_GAP = [800, 300];
var LAST_LEFT_ROW = [220, 1040];
var SOFTWARE_INFO = [1044, 794];
var BUILD_NUMBER = [989, 675];
var DIALOG_OK = [1506, 1049];
var STAY_AWAKE = [1786, 668];
var DEV_SCROLL = 14;
var USB_DEBUG_ROW = [1004, 821];
var RSA_ALWAYS = [905, 963];
var RSA_ALLOW = [1092, 1041];
function steps(p, ui2) {
  const wait = async (s, why) => {
    if (why) ui2.log(`  waiting ${s}s ${why}`);
    await sleep(s * 1e3);
  };
  return [
    ["welcome", "First page: language English (United States), then Start", async () => {
      await p.click(LANGUAGE);
      await wait(2);
      await p.wheel(LANGUAGE, LANG_SCROLL);
      await wait(1);
      await p.click(ENGLISH_US);
      await wait(1);
      await p.click(LANG_OK);
      await wait(3);
      await p.click(START);
      await wait(6, "for the terms page");
    }],
    ["terms", "For your review: licence and privacy ticked, diagnostic data off, Agree", async () => {
      await p.click(EULA);
      await wait(1);
      await p.click(PRIVACY);
      await wait(1);
      await p.click(BOTTOM_RIGHT);
      await wait(14, "for Easy setup");
    }],
    ["easy_setup", "Easy setup with another device: Set up manually", async () => {
      await p.click(SET_UP_MANUALLY);
      await wait(12, "for the Wi-Fi list");
    }],
    ["wifi", "Wi-Fi: Skip (joined later over adb)", async () => {
      await p.click(BOTTOM_RIGHT);
      await wait(4);
      await p.click(WIFI_SKIP_DIALOG);
      await wait(9, "for Date & time");
    }],
    ["date_time", "Date & time: Next", async () => {
      await p.click(BOTTOM_RIGHT);
      await wait(9, "for Protect your tablet");
    }],
    ["protect", "Protect your tablet: Skip, Skip anyway", async () => {
      await p.click(BOTTOM_RIGHT);
      await wait(4);
      await p.click(PROTECT_SKIP_ANYWAY);
      await wait(10, "for Google services");
    }],
    ["google", "Google services: usage and diagnostic data off, Accept", async () => {
      await p.click(BOTTOM_RIGHT);
      await wait(5);
      await p.click(GOOGLE_DIAGNOSTICS);
      await wait(3);
      await p.click(BOTTOM_RIGHT);
      await wait(5);
      await p.click(BOTTOM_RIGHT);
      await wait(10, "for Samsung services");
    }],
    ["samsung", "Samsung services: Auto Blocker off (it blocks USB commands), extras off, Agree", async () => {
      for (const xy of SAMSUNG_TICKS) {
        await p.click(xy);
        await wait(2);
      }
      await p.click(BOTTOM_RIGHT);
      await wait(9);
      await p.click(BOTTOM_RIGHT);
      await wait(10, "for Display mode");
    }],
    ["display", "Display mode: Light, Next", async () => {
      await p.click(BOTTOM_RIGHT);
      await wait(22, "for 'You're all set up'");
    }],
    ["done", "You're all set up: Home (the tablet drops off USB and comes back)", async () => {
      p.quiet(2e4);
      await p.click(HOME_BUTTON);
      await wait(20, "for the tablet to come back on USB");
      await p.reconnect({ onReplug: ui2.replug });
      ui2.replugDone();
    }],
    ["settings", "Settings: About tablet > Software information > Build number x8", async () => {
      await p.keys("meta+i");
      await wait(5, "for Settings");
      await p.click(PANE_GAP);
      await wait(2);
      await p.wheel(LEFT_PANE, -40);
      await wait(3);
      await p.click(LAST_LEFT_ROW);
      await wait(3);
      await p.click(SOFTWARE_INFO);
      await wait(3);
      await p.click(BUILD_NUMBER, { times: 8, gap: 450 });
      await wait(2);
      await p.click(DIALOG_OK);
      await wait(3);
    }],
    ["usb_debugging", "Developer options: Stay awake on, USB debugging on", async () => {
      await p.wheel(LEFT_PANE, -40);
      await wait(3);
      await p.click(LAST_LEFT_ROW);
      await wait(4);
      await p.click(STAY_AWAKE);
      await wait(2);
      await p.wheel(RIGHT_PANE, -DEV_SCROLL);
      await wait(4);
      await p.click(USB_DEBUG_ROW);
      await wait(3);
      await p.click(DIALOG_OK);
      await wait(3);
    }]
  ];
}
async function connectAndAllow(p, serial, ui2) {
  let tablet = null, err = null;
  const pending = Tablet.connect(serial, ui2.log, { timeoutMs: 12e4 }).then((t) => tablet = t, (e) => err = e);
  for (let i = 0; i < 24 && !tablet && !err; i++) await sleep(500);
  if (!tablet && !err) {
    ui2.log("  allowing USB debugging for this browser");
    await p.click(RSA_ALWAYS);
    await sleep(1500);
    await p.click(RSA_ALLOW);
    await sleep(3e3);
    if (!tablet && !err) ui2.log('  (if the tablet still asks "Allow USB debugging?": tick Always allow and tap Allow)');
  }
  await pending;
  if (err) throw err;
  return tablet;
}

// src/ui.js
async function dump(t, tries = 8) {
  for (let i = 0; i < tries; i++) {
    const out = await t.sh("uiautomator dump --compressed /sdcard/ui.xml 2>&1");
    if (out.includes("dumped")) {
      const xml = await t.sh("cat /sdcard/ui.xml");
      const doc = new DOMParser().parseFromString(xml.slice(xml.indexOf("<")), "text/xml");
      if (!doc.querySelector("parsererror")) return doc;
    }
    await sleep(800);
  }
  return null;
}
var all = (doc) => doc ? [...doc.getElementsByTagName("node")] : [];
var attr = (n, a) => n.getAttribute(a) || "";
function bounds(n) {
  return attr(n, "bounds").match(/\d+/g).map(Number);
}
function centre(n) {
  const [x1, y1, x2, y2] = bounds(n);
  return [x1 + x2 >> 1, y1 + y2 >> 1];
}
var label = (n) => attr(n, "content-desc") || attr(n, "text");
var appName = (n) => label(n).split(",")[0].trim();
async function screen(t) {
  return all(await dump(t, 1)).map((n) => {
    const [x, y] = centre(n);
    return { text: attr(n, "text"), desc: attr(n, "content-desc"), x, y };
  }).filter((n) => n.text || n.desc);
}
async function tap(t, x, y) {
  await t.sh(`input tap ${x} ${y}`);
}
async function tapText(t, nodes, text) {
  const hit = nodes.find((n) => n.text === text);
  if (hit) await tap(t, hit.x, hit.y);
  return !!hit;
}
async function tapMenu(t, doc, ...names) {
  for (const n of all(doc)) {
    if (names.includes(attr(n, "text")) || names.includes(attr(n, "content-desc").split(",")[0])) {
      const [x, y] = centre(n);
      await tap(t, x, y);
      await sleep(1200);
      return true;
    }
  }
  return false;
}
async function longPress(t, x, y, ms = 1200) {
  await t.sh(`input swipe ${x} ${y} ${x + 1} ${y + 1} ${ms}`);
  await sleep(1400);
}

// src/setup.js
var DEVICE_NAME = "Decent Tablet";
var SCREEN_TIMEOUT_MS = 6e5;
var LAUNCHER = "com.sec.android.app.launcher";
var KEEP = ["Decaid", "Decent Help"];
var POSITIONS = { "Decaid": [330, 302], "Decent Help": [330, 882] };
var TILES = ["decentespresso.com", "decentespresso.com/support", "decentespresso.com/help", "decentespresso.com/contact"];
var BLOAT = [
  // installers that keep adding apps in the first minutes online: first
  "com.samsung.android.app.omcagent",
  "com.rsupport.rs.activity.rsupport.aas2",
  // no use on a Wi-Fi tablet that only runs Decaid
  "com.samsung.android.dialer",
  "com.samsung.android.app.contacts",
  "com.samsung.android.messaging",
  "com.sec.android.gallery3d",
  "com.sec.android.app.samsungapps",
  // partner apps
  "com.netflix.mediaclient",
  "com.netflix.partner.activation",
  "com.spotify.music",
  "com.microsoft.office.outlook",
  "com.microsoft.office.officehubrow",
  "com.microsoft.skydrive",
  "com.microsoft.appmanager",
  "com.facebook.katana",
  "com.facebook.appmanager",
  "com.facebook.services",
  "com.facebook.system",
  "com.linkedin.android",
  // Google apps
  "com.google.android.apps.messaging",
  "com.google.android.gm",
  "com.google.android.youtube",
  "com.google.android.apps.youtube.music",
  "com.google.android.videos",
  "com.google.android.apps.photos",
  "com.google.android.apps.docs",
  "com.google.android.apps.maps",
  "com.google.android.apps.tachyon",
  "com.google.android.apps.googleassistant",
  "com.google.android.apps.subscriptions.red",
  "com.google.android.keep",
  "com.google.android.calendar",
  "com.google.android.apps.magazines",
  // Samsung extras
  "com.sec.android.app.sbrowser",
  "com.samsung.android.app.spage",
  "com.samsung.android.game.gamehome",
  "com.samsung.android.game.gametools",
  "com.samsung.sree",
  "com.samsung.android.voc",
  "com.samsung.android.app.notes",
  "com.sec.android.app.voicenote",
  "com.sec.android.app.kidshome",
  "com.samsung.android.kidsinstaller",
  "com.samsung.android.calendar",
  "com.samsung.android.app.reminder",
  "com.sec.android.app.shealth",
  "com.samsung.android.tvplus",
  "com.samsung.android.oneconnect",
  "com.samsung.android.app.tips",
  "com.samsung.android.arzone",
  "com.samsung.android.galaxy",
  "com.sec.android.easyMover",
  "com.samsung.android.smartswitchassistant",
  "com.samsung.android.app.watchmanagerstub",
  "com.samsung.android.bixby.agent",
  "com.samsung.android.bixby.wakeup",
  "com.samsung.android.visionintelligence",
  "com.samsung.android.app.routines",
  "com.samsung.android.mobileservice",
  "com.samsung.android.homemode",
  // Daily Board
  "com.sec.android.app.clockpackage",
  "com.sec.android.app.popupcalculator",
  "com.samsung.android.app.parentalcare",
  "com.samsung.android.stickercenter",
  "com.samsung.android.game.gos",
  "com.samsung.android.galaxycontinuity",
  "com.google.android.googlequicksearchbox",
  "com.sec.android.daemonapp"
  // Google app, Weather widget
];
var q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
var globRe = (g) => new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$");
async function sha256hex(bytes) {
  const h = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function fetchDecaid(base, log) {
  const sums = await (await fetch(base + "decaid-latest-SHA256SUMS.txt", { cache: "no-store" })).text();
  const want = (sums.match(/^([0-9a-f]{64})\s+\*?decaid-android-latest\.apk$/m) || [])[1];
  if (!want) throw new Error("no checksum for decaid-android-latest.apk in the release");
  log("downloading the latest Decaid");
  const apk = new Uint8Array(await (await fetch(base + "decaid-android-latest.apk", { cache: "no-store" })).arrayBuffer());
  if (await sha256hex(apk) !== want) throw new Error("Decaid checksum mismatch");
  log(`Decaid ready (${(apk.length / 1048576).toFixed(1)} MB, checksum ok)`);
  return apk;
}
var Setup = class {
  // t: Tablet; ui: {log, ok, warn, say}; opts: {decaid: bytes, helpApk: bytes, wifi: {ssid, pass},
  // skipOs, forgetWifi}
  constructor(t, ui2, opts) {
    this.t = t;
    this.ui = ui2;
    this.o = opts;
  }
  get steps() {
    return [
      ["prepare", "Prepare", this.prepare],
      ["wifi", "0. Wi-Fi", this.wifi],
      ["osupdate", "1. Samsung OS update", this.osUpdate],
      ["bloat", "2. Removing bloatware", this.removeBloat],
      ["decaid", "3. Decaid", this.installDecaid],
      ["help", "4. Help icon and wallpaper", this.helpAndWallpaper],
      ["settings", "5. Settings", this.settings],
      ["settle", "5b. Waiting for background app installs", this.settle],
      ["chrome", "5c. Chrome ready to use", this.chrome],
      ["home", "6. Home screen: only Decaid and Decent Help", this.home],
      ["finish", "7. Wi-Fi, reboot, final check", this.finish]
    ];
  }
  async run(from = "prepare") {
    const steps2 = this.steps;
    let i = steps2.findIndex((s) => s[0] === from);
    if (i < 0) i = 0;
    for (const [, title, fn] of steps2.slice(i)) {
      this.ui.say(title);
      await fn.call(this);
    }
  }
  sh(c) {
    return this.t.sh(c);
  }
  run_(c) {
    return this.t.run(c);
  }
  async put(ns, key, val) {
    await this.run_(`settings put ${ns} ${key} ${q(val)}`);
  }
  async get(ns, key) {
    try {
      return (await this.sh(`settings get ${ns} ${key}`)).trim();
    } catch {
      return "";
    }
  }
  async check(ns, key, val, what) {
    await this.get(ns, key) === String(val) ? this.ui.ok(what) : this.ui.warn(`not set: ${what} (${ns} ${key} should be ${val})`);
  }
  async packages() {
    return new Set((await this.sh("pm list packages")).split("\n").map((l) => l.replace("package:", "").trim()).filter(Boolean));
  }
  // After a reboot: wait for adb (same tablet) and for Android to finish booting.
  async reconnect(waitMs = 3e4) {
    await this.t.close();
    await sleep(waitMs);
    this.t = await Tablet.connect(this.t.serial, this.ui.log, { timeoutMs: 30 * 6e4 });
    while ((await this.sh("getprop sys.boot_completed").catch(() => "")).trim() !== "1") await sleep(3e3);
  }
  // ---- what state is the tablet in? ------------------------------------------------------------
  async state() {
    const accounts = [...(await this.sh("dumpsys account").catch(() => "")).matchAll(/Account \{name=[^,]*, type=([^}]+)\}/g)].map((m) => m[1]);
    return {
      model: (await this.sh("getprop ro.product.model")).trim(),
      android: (await this.sh("getprop ro.build.version.release")).trim(),
      build: (await this.sh("getprop ro.build.display.id")).trim(),
      setUp: await this.get("secure", "user_setup_complete") === "1",
      noPin: /verified successfully/i.test(await this.sh("locksettings verify 2>&1").catch(() => "")),
      samsungAccount: accounts.includes("com.osp.app.signin"),
      googleAccount: accounts.includes("com.google")
    };
  }
  // Why a factory reset from here would stop at a password prompt, or "" if nothing is in the way.
  resetBlocker(s) {
    if (s.samsungAccount) return "a Samsung account is signed in: remove it first (Settings > Accounts and backup > Manage accounts)";
    if (!s.noPin) return "a screen lock PIN, password or pattern is set: remove it first (Settings > Lock screen > Screen lock type > None)";
    return "";
  }
  // Samsung's Reset page (Settings$ResetDashboardFragmentActivity: FactoryResetActivity itself needs
  // the MASTER_CLEAR permission). Its right-hand column has a "Factory data reset" shortcut (scroll
  // the column to reach it); that page has a Reset button, then "Delete all". All found by text.
  // The tablet then erases itself and restarts on the first setup screen (adb is gone).
  async factoryReset() {
    await this.run_("input keyevent WAKEUP");
    await this.run_("am force-stop com.android.settings");
    await this.run_("am start -n 'com.android.settings/.Settings$ResetDashboardFragmentActivity'");
    await sleep(4e3);
    let onResetPage = false;
    for (let i = 0; i < 15; i++) {
      const nodes = await screen(this.t);
      if (nodes.some((n) => /password|PIN|pattern/i.test(n.text) && /enter|confirm|verify/i.test(n.text)))
        throw new Error("the tablet asks for a password or PIN before resetting: remove the screen lock or account first");
      if (await tapText(this.t, nodes, "Delete all")) {
        this.ui.ok("factory reset started: the tablet erases itself and restarts");
        return;
      }
      if (onResetPage) {
        const btn = nodes.find((n) => n.text === "Reset" && n.y > 200);
        if (btn) {
          await tap(this.t, btn.x, btn.y);
          await sleep(2500);
        } else await sleep(1500);
        continue;
      }
      const fdr = nodes.find((n) => n.text === "Factory data reset" && n.y > 200);
      if (fdr) {
        await tap(this.t, fdr.x, fdr.y);
        onResetPage = true;
        await sleep(3e3);
        continue;
      }
      await this.run_("input swipe 1437 1000 1437 300 400");
      await sleep(1500);
    }
    throw new Error("couldn't get through Settings > Factory data reset");
  }
  // ---- prepare ---------------------------------------------------------------------------------
  async prepare() {
    const model = await this.sh("getprop ro.product.model");
    this.ui.log(`Tablet ${this.t.serial}: ${model}, Android ${await this.sh("getprop ro.build.version.release")}, build ${await this.sh("getprop ro.build.display.id")}`);
    if (!model.startsWith("SM-X21")) this.ui.warn(`written for the Galaxy Tab A9+ (SM-X210/X216); this is a ${model}`);
    await this.run_("svc power stayon usb");
    await this.put("global", "adb_allowed_connection_time", 0);
  }
  async wifiUp() {
    return /Wifi is connected to/.test(await this.sh("cmd wifi status").catch(() => ""));
  }
  // ---- 0. Wi-Fi --------------------------------------------------------------------------------
  async wifi() {
    const { ssid, pass } = this.o.wifi || {};
    if (!ssid || !pass) {
      if (!await this.wifiUp()) this.ui.warn("no Wi-Fi details: the OS update and Chrome's Decent tiles are skipped");
      return;
    }
    this.ui.log(`joining ${ssid}`);
    await this.run_("svc wifi enable");
    await sleep(3e3);
    const re = globRe(ssid);
    let cands = [];
    for (let i = 0; i < 3 && !cands.length; i++) {
      await this.run_("cmd wifi start-scan");
      await sleep(4e3);
      const best = /* @__PURE__ */ new Map();
      for (const line of (await this.sh("cmd wifi list-scan-results").catch(() => "")).split("\n").slice(1)) {
        const f = line.trim().split(/\s+/);
        if (f.length < 6) continue;
        const rssi = parseInt(f[2]), name = f.slice(4, -1).join(" "), flags = f[f.length - 1];
        if (re.test(name) && (!best.has(name) || rssi > best.get(name).rssi)) best.set(name, { rssi, flags });
      }
      cands = [...best].sort((a, b) => b[1].rssi - a[1].rssi).map(([name, v]) => ({ name, flags: v.flags }));
    }
    if (!cands.length) cands = [{ name: ssid, flags: "[WPA2-PSK]" }];
    for (const c of cands) {
      const sec = /PSK/.test(c.flags) ? "wpa2" : /SAE/.test(c.flags) ? "wpa3" : "wpa2";
      this.ui.log(`   trying ${c.name} (${sec})`);
      await this.run_(`cmd wifi connect-network ${q(c.name)} ${sec} ${q(pass)}`);
      for (let i = 0; i < 15 && !await this.wifiUp(); i++) await sleep(2e3);
      if (await this.wifiUp()) {
        this.ui.ok(`Wi-Fi connected to ${c.name}`);
        return;
      }
      await this.forgetWifi();
    }
    this.ui.warn(`Wi-Fi didn't connect to any ${ssid} network (check the password)`);
  }
  async forgetWifi() {
    const ids = new Set((await this.sh("cmd wifi list-networks").catch(() => "")).split("\n").slice(1).map((l) => l.trim().split(/\s+/)[0]).filter((x) => /^\d+$/.test(x)));
    for (const id of ids) await this.run_(`cmd wifi forget-network ${id}`);
  }
  // ---- 1. Samsung OS update (port of samsung-update.py) -----------------------------------------
  async osUpdate() {
    if (this.o.skipOs) {
      this.ui.log("   skipped");
      return;
    }
    if (!await this.wifiUp()) {
      this.ui.warn("no Wi-Fi: OS update skipped");
      return;
    }
    const OPEN = "com.android.settings/.Settings$SoftwareUpdateSettingLaunchActivity";
    const build = async () => (await this.sh("getprop ro.build.display.id")).trim();
    const openPage = async () => {
      await this.run_("input keyevent WAKEUP");
      await this.run_("wm dismiss-keyguard");
      await this.run_(`am start -n '${OPEN}'`);
      await sleep(3e3);
      for (let i = 0; i < 5; i++) {
        if (await tapText(this.t, await screen(this.t), "Download and install")) return true;
        await sleep(2e3);
      }
      return false;
    };
    const start = Date.now();
    let installs = 0, last = "", lastCheck = Date.now();
    this.ui.log(`   build ${await build()}`);
    if (!await openPage()) {
      this.ui.warn("couldn't find 'Download and install' in Settings > Software update");
      return;
    }
    let texts = "";
    while (Date.now() - start < 90 * 6e4) {
      await sleep(5e3);
      const nodes = await screen(this.t);
      texts = nodes.map((n) => n.text).join(" | ");
      if (/software is up to date/i.test(texts)) {
        this.ui.ok(`software is up to date (build ${await build()}, ${installs} update(s) installed)`);
        await this.run_("input keyevent HOME");
        return;
      }
      if (await tapText(this.t, nodes, "Install now")) {
        const before = await build();
        installs++;
        this.ui.log(`   installing update ${installs}: the tablet restarts, this takes several minutes`);
        await this.reconnect(6e4);
        await sleep(2e4);
        await this.run_("svc power stayon usb");
        this.ui.log(`   rebooted: ${before} -> ${await build()}`);
        if (!await openPage()) {
          this.ui.warn("couldn't reopen Software update after the reboot");
          return;
        }
        continue;
      }
      if (nodes.some((n) => n.text === "Download and install") && Date.now() - lastCheck > 3e4) {
        await tapText(this.t, nodes, "Download and install");
        lastCheck = Date.now();
        this.ui.log("   checking for more updates");
        continue;
      }
      for (const l of ["Download", "Resume", "Retry", "OK"]) if (await tapText(this.t, nodes, l)) {
        this.ui.log(`   tapped ${l}`);
        break;
      }
      const m = texts.match(/(\d+)%/);
      const state = m ? `downloading ${m[1]}%` : texts.includes("Checking") ? "checking" : "";
      if (state && state !== last) {
        this.ui.log(`   ${state}`);
        last = state;
      }
    }
    this.ui.warn("OS update didn't finish in 90 min: Settings > Software update > Download and install");
  }
  // ---- 2. bloatware --------------------------------------------------------------------------
  async removeBloat() {
    const have = await this.packages();
    let n = 0;
    for (const p of BLOAT) {
      if (!have.has(p)) continue;
      if (/Success/.test(await this.sh(`pm uninstall -k --user 0 ${p}`).catch(() => ""))) {
        n++;
        this.ui.log(`   - ${p}`);
      }
    }
    this.ui.ok(`${n} apps removed`);
  }
  // ---- 3. Decaid -----------------------------------------------------------------------------
  async installDecaid() {
    this.ui.log("   " + await this.t.install(this.o.decaid, "decaid.apk", "-r -g"));
    const pkgs = await this.packages();
    this.decaidPkg = pkgs.has("net.tadel.reaprime") ? "net.tadel.reaprime" : [...pkgs].find((p) => /decaid/i.test(p)) || "net.tadel.reaprime";
    const ver = ((await this.sh(`dumpsys package ${this.decaidPkg}`)).match(/versionName=(\S+)/) || [])[1];
    this.ui.ok(`${this.decaidPkg} ${ver || ""}`);
    if ((await this.sh(`dumpsys package ${this.decaidPkg}`)).includes("android.permission.SYSTEM_ALERT_WINDOW")) {
      await this.run_(`appops set ${this.decaidPkg} SYSTEM_ALERT_WINDOW allow`);
      /allow/.test(await this.sh(`appops get ${this.decaidPkg} SYSTEM_ALERT_WINDOW`)) ? this.ui.ok("Decaid may open itself at boot") : this.ui.warn("couldn't allow Decaid to display over other apps");
    }
  }
  // ---- 4. Help app + wallpaper ---------------------------------------------------------------
  async helpAndWallpaper() {
    this.ui.log("   " + await this.t.install(this.o.helpApk, "decent-help.apk"));
    await this.run_("logcat -c");
    await this.run_("am start -W -n com.decentespresso.help/.SetWallpaperActivity --ez lock true");
    await sleep(2e3);
    /wallpaper set/.test(await this.sh("logcat -d -s DecentHelp:I")) ? this.ui.ok("wallpaper set (home and lock screen)") : this.ui.warn("wallpaper not set");
  }
  // ---- 5. Settings ---------------------------------------------------------------------------
  async settings() {
    await this.run_("cmd role add-role-holder android.app.role.BROWSER com.android.chrome");
    (await this.sh("cmd role get-role-holders android.app.role.BROWSER").catch(() => "")).trim() === "com.android.chrome" ? this.ui.ok("Chrome is the default browser") : this.ui.warn("set Chrome as default browser by hand");
    (await this.packages()).has("com.samsung.android.homemode") ? this.ui.warn("Daily Board still installed") : this.ui.ok("Daily Board off");
    await this.put("system", "screen_off_timeout", SCREEN_TIMEOUT_MS);
    await this.check("system", "screen_off_timeout", SCREEN_TIMEOUT_MS, `screen turns off after ${SCREEN_TIMEOUT_MS / 6e4} min idle (on battery)`);
    await this.put("global", "stay_on_while_plugged_in", 3);
    await this.check("global", "stay_on_while_plugged_in", 3, "screen stays on while charging");
    await this.run_("locksettings set-disabled true");
    (await this.sh("locksettings get-disabled").catch(() => "")).trim() === "true" ? this.ui.ok("no lock screen") : this.ui.warn("lock screen still on");
    await this.put("global", "function_key_config_longpress_type", 1);
    await this.put("global", "function_key_config_longpress_selected_item", "long_press_power_off");
    await this.put("global", "function_key_config_longpress_value", "globalAction/globalAction");
    await this.put("global", "function_key_config_longpress_intent", '{"intentUri":"intent:#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;component=globalAction/globalAction;end","type":0}');
    await this.put("global", "power_button_long_press", 1);
    await this.check("global", "power_button_long_press", 1, "side button long press opens the power-off menu");
    await this.put("system", "screen_brightness_mode", 0);
    await this.put("system", "screen_brightness", 255);
    await this.check("system", "screen_brightness", 255, "brightness 100%, adaptive brightness off");
    await this.run_("cmd media_session volume --stream 3 --set 0");
    await this.run_("cmd media_session volume --stream 1 --set 0");
    this.ui.ok("media and system volume 0");
    await this.put("global", "taskbar_recent_apps_enabled", 0);
    await this.check("global", "taskbar_recent_apps_enabled", 0, "no recent apps in the dock");
    await this.put("global", "device_name", DEVICE_NAME);
    await this.put("system", "device_name", DEVICE_NAME);
    await this.put("secure", "bluetooth_name", DEVICE_NAME);
    await this.run_("svc bluetooth disable");
    await sleep(2e3);
    await this.run_("svc bluetooth enable");
    await sleep(4e3);
    const bt = ((await this.sh("dumpsys bluetooth_manager").catch(() => "")).match(/^\s*name:\s*(.*)$/m) || [])[1]?.trim();
    bt === DEVICE_NAME ? this.ui.ok(`named "${DEVICE_NAME}", Bluetooth on`) : this.ui.warn(`Bluetooth name is "${bt}", not "${DEVICE_NAME}"`);
    await this.run_(`am force-stop ${LAUNCHER}`);
  }
  // ---- 5b. wait for Play/Samsung background installs, then remove again ------------------------
  async settle() {
    let last = [...await this.packages()].sort().join(), still = 0;
    for (let i = 0; i < 90 && still < 180; i++) {
      await sleep(1e4);
      const now = [...await this.packages()].sort().join();
      if (now === last) still += 10;
      else {
        still = 0;
        last = now;
        this.ui.log("   (new apps arrived, waiting)");
      }
    }
    await this.removeBloat();
  }
  // ---- 5c. Chrome first run (port of chrome-firstrun.py) ---------------------------------------
  async chrome() {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (await this.chromeFirstRun()) return;
      this.ui.log("   (Chrome's first-run screens are slow: restarting Chrome)");
      await this.run_("am force-stop com.android.chrome");
      await sleep(2e3);
    }
    this.ui.warn("Chrome's first-run screens didn't finish: open Chrome once, choose 'Use without an account'");
    await this.run_("input keyevent HOME");
  }
  async chromeFirstRun() {
    const ANSWERS = ["Use without an account", "No thanks", "No, thanks", "Got it", "Google", "Set as default", "Continue", "More"];
    const DONE = ["Customize and control Google Chrome", "Signed out. Opens options to sign in."];
    await this.run_("monkey -p com.android.chrome -c android.intent.category.LAUNCHER 1");
    await sleep(5e3);
    for (let i = 0; i < 30; i++) {
      const nodes = await screen(this.t);
      if (nodes.some((n) => n.text === "Open in Incognito tab")) {
        await this.run_("input keyevent BACK");
        await sleep(1e3);
        continue;
      }
      if (nodes.some((n) => DONE.includes(n.desc))) {
        this.ui.ok("Chrome set up (no account, notifications off)");
        await this.chromeTiles();
        await this.chromeNewTab();
        await this.run_("input keyevent HOME");
        return true;
      }
      for (const a of ANSWERS) if (await tapText(this.t, nodes, a)) {
        this.ui.log(`   Chrome: ${a}`);
        break;
      }
      await sleep(3e3);
    }
    return false;
  }
  async tapId(rid) {
    const n = all(await dump(this.t)).find((x) => attr(x, "resource-id") === `com.android.chrome:id/${rid}`);
    if (n) await tap(this.t, ...centre(n));
    return !!n;
  }
  async declinePrompts() {
    for (let i = 0; i < 6; i++) {
      const n = await screen(this.t);
      if (await tapText(this.t, n, "More")) {
        await sleep(1e3);
        continue;
      }
      if (await tapText(this.t, n, "No thanks") || await tapText(this.t, n, "Got it")) {
        this.ui.log("   Chrome: declined a prompt");
        await sleep(1500);
        continue;
      }
      break;
    }
  }
  // New-tab tiles come from Chrome's most-visited history: type each address a decreasing number
  // of times so they come out in TILES order.
  async chromeTiles() {
    if (!/1 received/.test(await this.sh("ping -c1 -W3 decentespresso.com").catch(() => ""))) {
      this.ui.log("   ! no internet: skipped the Decent tiles in Chrome");
      return;
    }
    for (let rank = 0; rank < TILES.length; rank++) {
      for (let k = 0; k < TILES.length - rank; k++) {
        if (!await this.tapId("url_bar")) await this.tapId("search_box_text");
        await sleep(1e3);
        await this.run_(`input text ${TILES[rank]}`);
        await this.run_("input keyevent ENTER");
        await sleep(5e3);
        await this.declinePrompts();
      }
    }
    for (let i = 0; i < 30; i++) {
      await this.run_("input keycombination 113 51");
      await sleep(400);
    }
    await this.run_("am force-stop com.android.chrome");
    await this.run_("monkey -p com.android.chrome -c android.intent.category.LAUNCHER 1");
    await sleep(5e3);
    await this.declinePrompts();
  }
  async chromeNewTab() {
    await this.run_("input keycombination 113 48");
    await sleep(6e3);
    for (let i = 0; i < 4; i++) {
      if (!await tapText(this.t, await screen(this.t), "No thanks")) break;
      this.ui.log("   Chrome: No thanks");
      await sleep(1500);
    }
    let removed = 0;
    for (let i = 0; i < 16; i++) {
      const tile = (await screen(this.t)).find((n) => /^[^:]+: \S+\.\S+$/.test(n.desc) && !n.desc.endsWith(": decentespresso.com"));
      if (!tile) break;
      await this.run_(`input swipe ${tile.x} ${tile.y} ${tile.x + 1} ${tile.y + 1} 1000`);
      await sleep(1300);
      if (await tapText(this.t, await screen(this.t), "Remove")) {
        removed++;
        await sleep(1500);
      } else {
        await this.run_("input keyevent BACK");
        await sleep(1e3);
        break;
      }
    }
    this.ui.ok(`removed ${removed} default shortcut tiles from Chrome's new-tab page`);
    await this.declinePrompts();
    await tap(this.t, 1866, 1074);
    await sleep(2e3);
    if (await tapText(this.t, await screen(this.t), "Discover feed")) {
      await sleep(1500);
      const sw = all(await dump(this.t)).find((n) => attr(n, "class") === "android.widget.Switch");
      if (sw && attr(sw, "checked") === "true") {
        await tap(this.t, ...centre(sw));
        await sleep(1e3);
      }
      this.ui.ok("Discover feed off");
      await this.run_("input keyevent BACK");
      await sleep(800);
    }
    await this.run_("input keyevent BACK");
    await sleep(1e3);
    const tiles = (await screen(this.t)).filter((n) => n.desc.endsWith(": decentespresso.com")).map((n) => n.desc.split(":")[0].slice(0, 30));
    this.ui.ok(`Chrome tiles: ${tiles.join(", ") || "none"}`);
  }
  // ---- 6. Home screen (port of tidy-home.py) ---------------------------------------------------
  async goHome() {
    await this.run_("input keyevent HOME");
    await sleep(600);
    await this.run_("input keyevent HOME");
    await sleep(1200);
  }
  homeItems(doc) {
    return all(doc).filter((n) => {
      if (attr(n, "package") !== LAUNCHER || attr(n, "long-clickable") !== "true") return false;
      const rid = attr(n, "resource-id");
      const isIcon = rid.endsWith("/icon") || rid.endsWith("/folder_icon_view");
      const isWidget = [...n.getElementsByTagName("node")].some((c) => attr(c, "class").endsWith("AppWidgetHostView"));
      return isIcon || isWidget;
    });
  }
  pageCount(doc) {
    for (const n of all(doc)) {
      const m = attr(n, "content-desc").match(/Page \d+ of (\d+)/);
      if (m) return +m[1];
    }
    return 1;
  }
  async clearPage() {
    const stuck = /* @__PURE__ */ new Set();
    for (let i = 0; i < 40; i++) {
      const todo = this.homeItems(await dump(this.t)).filter((n2) => !stuck.has(label(n2)));
      if (!todo.length) return stuck;
      const n = todo[0], name = label(n) || "widget";
      let removed = false;
      for (let a = 0; a < 2 && !removed; a++) {
        await longPress(this.t, ...centre(n), 1200 + 600 * a);
        if (await tapMenu(this.t, await dump(this.t), "Remove", "Remove from Home")) removed = true;
        else {
          await this.run_("input keyevent BACK");
          await sleep(800);
        }
      }
      if (removed) this.ui.log(`   - removed ${name}`);
      else {
        this.ui.log(`   ! no Remove option for ${name}`);
        stuck.add(label(n));
      }
    }
    return stuck;
  }
  async clearAllPages() {
    for (let i = 0; i < 8; i++) {
      await this.goHome();
      await this.clearPage();
      if (this.pageCount(await dump(this.t)) <= 1) break;
      await this.run_("input swipe 1700 500 200 500 250");
      await sleep(1200);
      await this.clearPage();
    }
  }
  async openAppList() {
    for (let i = 0; i < 3; i++) {
      await this.goHome();
      await this.run_("input swipe 960 1000 960 250 300");
      await sleep(2e3);
      const doc = await dump(this.t);
      if (all(doc).some((n) => appName(n) === "Settings")) return doc;
    }
    return null;
  }
  async motion(kind, x, y) {
    await this.run_(`input motionevent ${kind} ${Math.round(x)} ${Math.round(y)}`);
  }
  async dragFromAppList(name, x, y) {
    const doc = await this.openAppList();
    const node = all(doc).find((n) => appName(n) === name && attr(n, "package") === LAUNCHER);
    if (!node) {
      this.ui.log(`   ! ${name} not found in the app list`);
      await this.goHome();
      return;
    }
    const [x1, y1] = centre(node);
    await this.motion("DOWN", x1, y1);
    await sleep(1400);
    await this.motion("MOVE", x1 + 40, y1 + 40);
    await sleep(1200);
    for (let i = 1; i <= 10; i++) {
      await this.motion("MOVE", x1 + 40 + (x - x1 - 40) * i / 10, y1 + 40 + (y - y1 - 40) * i / 10);
      await sleep(60);
    }
    await sleep(1e3);
    await this.motion("UP", x, y);
    await sleep(1800);
    await this.goHome();
    await sleep(1500);
    this.ui.log(`   + ${name} dragged to the home screen`);
  }
  byId(doc, rid) {
    return all(doc).find((n) => attr(n, "resource-id").endsWith("/" + rid));
  }
  async editMode() {
    await this.goHome();
    await longPress(this.t, 250, 1e3, 1300);
    return dump(this.t);
  }
  async tidyPages() {
    let doc = await this.editMode();
    for (let i = 0; i < 4; i++) {
      const sw2 = this.byId(doc, "minus_one_switch");
      if (!sw2 || attr(sw2, "checked") !== "true") break;
      const [x1, y1, x2, y2] = bounds(sw2);
      if (!(x1 < 960 && 960 < x2)) await tap(this.t, ...centre(sw2));
      else await tap(this.t, x2 - 28, y1 + y2 >> 1);
      await sleep(1400);
      doc = await dump(this.t);
    }
    const sw = this.byId(doc, "minus_one_switch");
    sw && attr(sw, "checked") === "true" ? this.ui.log("   ! media page (Google Discover) still on") : this.ui.log("   - media page (Google Discover) off");
    for (let i = 0; i < 6; i++) {
      await this.goHome();
      if (this.pageCount(await dump(this.t)) <= 1) break;
      await this.editMode();
      await this.run_("input swipe 1700 500 300 500 300");
      await sleep(1500);
      doc = await dump(this.t);
      const trash = all(doc).find((n) => {
        if (!attr(n, "resource-id").endsWith("/delete_page_layout")) return false;
        const [a, , b] = bounds(n);
        return a < 960 && 960 < b;
      });
      const hasApps = all(doc).some((n) => {
        if (attr(n, "package") !== LAUNCHER || !attr(n, "text").trim()) return false;
        const rid = attr(n, "resource-id");
        if (!(rid.endsWith("/icon") || rid.endsWith("/folder_icon_view"))) return false;
        const [a, , b] = bounds(n);
        return a < 960 && 960 < b || 500 < (a + b) / 2 && (a + b) / 2 < 1420;
      });
      if (!trash || hasApps) {
        this.ui.log("   ! extra page isn't empty; left it");
        break;
      }
      await tap(this.t, ...centre(trash));
      await sleep(1200);
      await tapMenu(this.t, await dump(this.t), "Delete", "Remove");
      await sleep(1e3);
      this.ui.log("   - empty page deleted");
    }
    await this.goHome();
  }
  drawerItems(doc) {
    const items = [];
    for (const n of all(doc)) {
      const t = attr(n, "text");
      if (!t || t === "Search" || attr(n, "package") !== LAUNCHER) continue;
      const [x1, y1, x2, y2] = bounds(n);
      if (x2 - x1 >= 150 && x2 - x1 <= 200 && y1 > 80 && y2 < 1e3) items.push({ row: Math.floor(y1 / 100), x1, t, n });
    }
    return items.sort((a, b) => a.row - b.row || a.x1 - b.x1);
  }
  async drag(x, y, tx, ty) {
    await this.motion("DOWN", x, y);
    await sleep(1e3);
    for (let i = 1; i <= 10; i++) {
      await this.motion("MOVE", x + (tx - x) * i / 10, y + (ty - y) * i / 10);
      await sleep(60);
    }
    await sleep(1500);
    await this.motion("MOVE", tx + 2, ty + 2);
    await sleep(1e3);
    await this.motion("UP", tx, ty);
    await sleep(1500);
  }
  async tidyDrawer() {
    this.ui.log("   tidying the app list");
    let doc = await this.openAppList();
    if (!doc) {
      this.ui.log("   ! couldn't open the app list");
      return false;
    }
    const real = /* @__PURE__ */ new Set();
    for (let i = 0; i < 40; i++) {
      const todo = this.drawerItems(doc).filter((it) => !real.has(it.t));
      if (!todo.length) break;
      const { t, n } = todo[0];
      await longPress(this.t, ...centre(n));
      const menu = new Set(all(await dump(this.t)).map((m) => (attr(m, "content-desc") || attr(m, "text")).split(",")[0]));
      if (t === "Pending\u2026" && menu.has("Uninstall")) {
        await tapMenu(this.t, await dump(this.t), "Uninstall");
        await sleep(1500);
        await tapMenu(this.t, await dump(this.t), "OK");
        await sleep(2e3);
        this.ui.log("   - cancelled a queued install");
      } else if (menu.has("Delete")) {
        await tapMenu(this.t, await dump(this.t), "Delete");
        await sleep(1200);
        await tapMenu(this.t, await dump(this.t), "Delete");
        await sleep(1500);
        this.ui.log(`   - dissolved the ${t} folder`);
      } else if (menu.has("Remove")) {
        await tapMenu(this.t, await dump(this.t), "Remove");
        await sleep(1200);
        this.ui.log(`   - removed leftover icon ${t}`);
      } else {
        real.add(t);
        await this.run_("input keyevent BACK");
        await sleep(800);
      }
      doc = await dump(this.t);
    }
    for (const [slot, name] of KEEP.entries()) {
      const items = this.drawerItems(await dump(this.t)), names2 = items.map((i) => i.t);
      if (!names2.includes(name) || names2.indexOf(name) === slot) continue;
      const [x1, y1, , y2] = bounds(items[slot].n);
      await this.drag(...centre(items[names2.indexOf(name)].n), x1 + 10, y1 + y2 >> 1);
    }
    const names = this.drawerItems(await dump(this.t)).map((i) => i.t);
    this.ui.log(`   app list: ${names.join(", ")}`);
    return names[0] === "Decaid" && names[1] === "Decent Help" && !names.includes("Pending\u2026");
  }
  async home() {
    this.ui.log("   clearing the home screen and dock");
    await this.clearAllPages();
    for (const [name, [x, y]] of Object.entries(POSITIONS)) await this.dragFromAppList(name, x, y);
    await this.tidyPages();
    const drawerOk = await this.tidyDrawer();
    await this.goHome();
    await sleep(1e3);
    const doc = await dump(this.t);
    const items = this.homeItems(doc).map((n) => appName(n)), pages = this.pageCount(doc);
    this.ui.log(`   home screen now: ${items.join(", ") || "nothing"} (${pages} page${pages > 1 ? "s" : ""})`);
    const placed = Object.fromEntries(this.homeItems(doc).map((n) => [appName(n), centre(n)]));
    const off = Object.entries(POSITIONS).filter(([k, [x, y]]) => placed[k] && (Math.abs(placed[k][0] - x) > 60 || Math.abs(placed[k][1] - y) > 60)).map(([k]) => k);
    const good = [...items].sort().join() === [...KEEP].sort().join() && pages === 1 && !off.length && drawerOk;
    good ? this.ui.ok("home screen: only Decaid and Decent Help") : this.ui.warn("home screen needs tidying by hand" + (off.length ? ` (not where planned: ${off.join(", ")})` : ""));
  }
  // ---- 7. finish ---------------------------------------------------------------------------
  async finish() {
    if (this.o.forgetWifi !== false) {
      await this.forgetWifi();
      await sleep(15e3);
      this.ui.ok("our Wi-Fi networks forgotten, Wi-Fi left on for the customer's network");
    }
    await this.put("global", "wifi_scan_always_enabled", 0);
    await this.run_("svc wifi enable");
    await this.t.reboot();
    await this.reconnect(15e3);
    await sleep(5e3);
    if (this.o.forgetWifi !== false) {
      if (/No networks/.test(await this.sh("cmd wifi list-networks"))) this.ui.ok("no saved Wi-Fi networks after the reboot");
      else {
        await this.forgetWifi();
        await sleep(15e3);
        /No networks/.test(await this.sh("cmd wifi list-networks")) ? this.ui.ok("Wi-Fi networks forgotten (second try)") : this.ui.warn("a Wi-Fi network is still saved: Settings > Connections > Wi-Fi, forget it");
      }
    }
    const pkg = this.decaidPkg || "net.tadel.reaprime";
    /Events injected/.test(await this.sh(`monkey -p ${pkg} -c android.intent.category.LAUNCHER 1 2>&1`).catch(() => "")) ? this.ui.ok("Decaid launched: check it opens") : this.ui.warn("Decaid didn't launch");
  }
};

// src/probe.js
function firmwareParts(fw) {
  const m = /^([A-Z0-9]+?)([A-Z]{2})([US])([0-9A-Z])([A-Z])([A-Z])([A-L])([0-9A-Z])$/.exec(fw || "");
  return m ? { region: m[2], bootloader: m[4], osLetter: m[5], year: m[6], month: m[7], rev: m[8] } : null;
}
var PROFILES = [
  {
    id: "tab-a9plus-bengle",
    name: "Galaxy Tab A9+ for the Bengle",
    models: ["SM-X210", "SM-X216"],
    screen: "1920x1200",
    wizard: ["E"],
    // X210XXSEEZK3 (One UI 8, Android 16), measured 2026-12-17
    android: ["16"]
  }
  // DE1 8" tablet: to be measured with John (different wallpaper).
];
var profileFor = (model) => PROFILES.find((p) => p.models.includes(model));
async function mtpInfo(dev2) {
  const iface = dev2.configuration?.interfaces.find((i) => i.alternate.interfaceClass === 6);
  if (!iface) return null;
  const alt = iface.alternate;
  const epIn = alt.endpoints.find((e) => e.direction === "in" && e.type === "bulk")?.endpointNumber;
  const epOut = alt.endpoints.find((e) => e.direction === "out" && e.type === "bulk")?.endpointNumber;
  if (!epIn || !epOut) return null;
  if (!dev2.opened) await dev2.open();
  try {
    await dev2.claimInterface(iface.interfaceNumber);
    const cmd = new DataView(new ArrayBuffer(12));
    cmd.setUint32(0, 12, true);
    cmd.setUint16(4, 1, true);
    cmd.setUint16(6, 4097, true);
    cmd.setUint32(8, 1, true);
    await dev2.transferOut(epOut, cmd.buffer);
    let buf = new Uint8Array(0);
    for (let i = 0; i < 8; i++) {
      const r = await dev2.transferIn(epIn, 16384);
      const b = new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
      const n = new Uint8Array(buf.length + b.length);
      n.set(buf);
      n.set(b, buf.length);
      buf = n;
      if (buf.length >= 12 && buf.length >= new DataView(buf.buffer).getUint32(0, true)) break;
    }
    const dv = new DataView(buf.buffer);
    if (dv.getUint16(4, true) !== 2) return null;
    let o = 12;
    const u16 = () => {
      const v = dv.getUint16(o, true);
      o += 2;
      return v;
    };
    const u322 = () => {
      const v = dv.getUint32(o, true);
      o += 4;
      return v;
    };
    const str = () => {
      const n = dv.getUint8(o);
      o += 1;
      let s = "";
      for (let i = 0; i < n; i++) {
        const c = u16();
        if (c) s += String.fromCharCode(c);
      }
      return s;
    };
    const arr = () => {
      const n = u322();
      o += 2 * n;
    };
    u16();
    u322();
    u16();
    str();
    u16();
    arr();
    arr();
    arr();
    arr();
    arr();
    const info = { manufacturer: str(), model: str(), firmware: str(), mtpSerial: str() };
    try {
      await dev2.transferIn(epIn, 512);
    } catch {
    }
    return info;
  } catch {
    return null;
  } finally {
    try {
      await dev2.releaseInterface(iface.interfaceNumber);
    } catch {
    }
  }
}
function judgeBeforeWizard(info) {
  if (!info) return { ok: false, reason: "couldn't read the tablet's model over USB (is it unlocked and on its first setup screen?)" };
  const profile = profileFor(info.model);
  if (!profile) return { ok: false, reason: `this is a ${info.model}: no setup is known for it` };
  const fw = firmwareParts(info.firmware);
  if (!fw || !profile.wizard.includes(fw.osLetter))
    return { ok: false, profile, reason: `${info.model} with Samsung software ${info.firmware}: its setup screens haven't been measured yet, so they can't be clicked through safely` };
  return { ok: true, profile };
}

// src/main.js
var DECAID_BASE = "decaid/";
var HELP_APK = "decent-help.apk";
var $ = (id) => document.getElementById(id);
var dev = new URLSearchParams(location.search).has("dev");
var warnings = [];
var ui = {
  log(msg) {
    const t = (/* @__PURE__ */ new Date()).toTimeString().slice(0, 8);
    $("log").textContent += `${t} ${msg}
`;
    $("log").scrollTop = $("log").scrollHeight;
    console.log(msg);
  },
  say(title) {
    ui.log(`== ${title}`);
    $("status").textContent = title;
  },
  ok(msg) {
    ui.log(`   \u2713 ${msg}`);
  },
  warn(msg) {
    ui.log(`   ! ${msg}`);
    warnings.push(msg);
  },
  replug() {
    banner("Unplug the tablet and plug it back in");
    ui.log("!! the tablet refuses the USB keyboard: unplug it and plug it back in");
  },
  replugDone() {
    banner(null);
  }
};
function choose(question, options) {
  return new Promise((resolve) => {
    const box = $("choice");
    box.hidden = false;
    box.innerHTML = `<p>${question}</p>` + options.map(([k, t], i) => `<button data-k="${k}" class="${i ? "secondary" : ""}">${t}</button>`).join("");
    box.querySelectorAll("button").forEach((b) => b.onclick = () => {
      box.hidden = true;
      box.innerHTML = "";
      ui.log(`   chose: ${b.textContent}`);
      resolve(b.dataset.k);
    });
  });
}
async function waitForReset(pad, serial) {
  pad.stopKeepAwake();
  const present = async () => (await navigator.usb.getDevices()).some((x) => x.serialNumber === serial);
  for (let i = 0; i < 60 && await present(); i++) await sleep(2e3);
  ui.log("   the tablet is erasing itself (a few minutes)");
  for (let i = 0; i < 300 && !await present(); i++) await sleep(2e3);
  ui.log("   back on USB: waiting for the first setup screen");
  await sleep(7e4);
  await pad.connect({ onReplug: ui.replug });
  banner(null);
  pad.startKeepAwake();
}
function banner(text) {
  $("banner").hidden = !text;
  $("banner").textContent = text || "";
}
window.__log = () => $("log").textContent;
if (!navigator.usb) {
  $("unsupported").hidden = false;
  $("start").disabled = true;
}
for (const id of ["ssid", "pass"]) {
  $(id).value = localStorage.getItem("wifi-" + id) || "";
  $(id).onchange = () => localStorage.setItem("wifi-" + id, $(id).value);
}
for (const id of ["osupdate", "forget"]) {
  const v = localStorage.getItem("opt-" + id);
  if (v !== null) $(id).checked = v === "1";
  $(id).onchange = () => localStorage.setItem("opt-" + id, $(id).checked ? "1" : "0");
}
var SETUP_STEPS = new Setup(null, ui, {}).steps.map(([k, t]) => [k, t]);
if (dev) {
  $("fromrow").hidden = false;
  $("anywayrow").hidden = false;
  const names = [...steps(null, ui).map(([k, t]) => [k, t]), ...SETUP_STEPS];
  $("from").innerHTML = names.map(([k, t]) => `<option value="${k}">${k}: ${t}</option>`).join("");
}
async function wifiDetails() {
  let ssid = $("ssid").value.trim(), pass = $("pass").value;
  if (!ssid && dev) {
    const r = await fetch("wifi.conf").catch(() => null);
    if (r?.ok) {
      const t = await r.text();
      ssid = (t.match(/^WIFI_SSID=(.*)$/m) || [])[1]?.trim();
      pass = (t.match(/^WIFI_PASS=(.*)$/m) || [])[1];
    }
  }
  return { ssid, pass };
}
async function pickTablet() {
  const find = async () => (await navigator.usb.getDevices()).find((x) => x.vendorId === SAMSUNG);
  let d = await find();
  if (!d && localStorage.getItem("tabletPicked")) {
    banner("Plug the tablet in");
    const wait = new Promise((ok) => navigator.usb.addEventListener("connect", ok, { once: true }));
    const timeout = sleep(4e3).then(() => null);
    while (!d) {
      await Promise.race([wait, timeout.then(() => sleep(2e3))]);
      d = await find();
    }
    banner(null);
  }
  if (!d) d = await navigator.usb.requestDevice({ filters: [{ vendorId: SAMSUNG }] });
  localStorage.setItem("tabletPicked", "1");
  ui.log(`tablet ${d.serialNumber} (${d.productName || "Samsung"})`);
  return d;
}
var running = false;
var openTablet = null;
$("start").onclick = async () => {
  if (running) return;
  running = true;
  $("start").disabled = true;
  warnings.length = 0;
  banner(null);
  const from = dev ? $("from").value : "welcome";
  let pad = null;
  try {
    const d = await pickTablet();
    ui.say("Downloading Decaid and Decent Help");
    const [decaid, helpApk] = await Promise.all([
      fetchDecaid(DECAID_BASE, ui.log),
      fetch(HELP_APK).then((r) => {
        if (!r.ok) throw new Error("Decent Help app not found");
        return r.arrayBuffer();
      }).then((b) => new Uint8Array(b))
    ]);
    pad = new Pad(ui.log);
    await pad.connect({ onReplug: ui.replug });
    banner(null);
    pad.startKeepAwake();
    await pad.do(() => pad.wake());
    await sleep(1e3);
    await pad.do(() => pad.wake());
    await sleep(2e3);
    let tablet = null, setupFrom = SETUP_STEPS.some(([k]) => k === from) ? from : "prepare";
    if (await findAdbDevice(d.serialNumber)) {
      ui.say("USB debugging is on: checking the tablet");
      tablet = openTablet = await connectAndAllow(pad, d.serialNumber, ui);
      const probe = new Setup(tablet, ui, {}), s = await probe.state();
      ui.log(`   ${s.model}, Android ${s.android}, build ${s.build}`);
      const profile = profileFor(s.model);
      if (!profile) throw new Error(`this is a ${s.model}: no setup is known for it`);
      if (!profile.android.includes(s.android) && !$("anyway").checked)
        throw new Error(`${s.model} on Android ${s.android}: this setup was tested on Android ${profile.android.join(", ")} only`);
      ui.ok(`known tablet: ${profile.name}`);
      if (s.setUp && from === "welcome") {
        const c = await choose("This tablet has already been set up.", [["erase", "Erase it and set it up again"], ["reapply", "Set it up again without erasing"], ["cancel", "Cancel"]]);
        if (c === "cancel") throw new Error("cancelled");
        if (c === "erase") {
          const why = probe.resetBlocker(s);
          if (why) throw new Error("can't erase it from here: " + why);
          ui.say("Factory reset");
          await probe.factoryReset();
          await tablet.close();
          tablet = null;
          await waitForReset(pad, d.serialNumber);
          setupFrom = "prepare";
        }
      }
    }
    if (!tablet) {
      ui.say("Identifying the tablet");
      const info = await mtpInfo(pad.dev);
      if (info) ui.log(`   ${info.model}, Samsung software ${info.firmware}`);
      const v = judgeBeforeWizard(info);
      if (!v.ok && !$("anyway").checked) throw new Error(v.reason);
      if (v.ok) ui.ok(`known tablet and software: ${v.profile.name}`);
      const clicks = steps(pad, ui);
      let ci = clicks.findIndex(([k]) => k === from);
      if (ci < 0) ci = 0;
      for (const [, title, fn] of clicks.slice(ci)) {
        ui.say(title);
        await fn();
      }
      ui.say("Connecting adb");
      tablet = openTablet = await connectAndAllow(pad, d.serialNumber, ui);
    }
    ui.ok("adb works: USB debugging is on and this browser is allowed");
    await pad.release();
    pad = null;
    const setup = new Setup(tablet, ui, {
      decaid,
      helpApk,
      wifi: await wifiDetails(),
      skipOs: !$("osupdate").checked,
      forgetWifi: $("forget").checked
    });
    try {
      await setup.run(setupFrom);
    } finally {
      openTablet = setup.t;
    }
    ui.say("Done");
    $("status").className = "done";
    $("status").textContent = warnings.length ? `Done, with ${warnings.length} thing(s) to check (marked ! below)` : "Done: unplug the tablet";
    ui.log("   Still to do by hand: pair the tablet with the Bengle in Decaid, then Decaid > Settings > Reset onboarding.");
    for (const w of warnings) ui.log(`   - ${w}`);
  } catch (e) {
    ui.log("! stopped: " + (e.message || e));
    $("status").textContent = "Stopped: " + (e.message || e);
    console.error(e);
  } finally {
    if (pad) await pad.release();
    if (openTablet) {
      await openTablet.close();
      openTablet = null;
    }
    running = false;
    $("start").disabled = false;
  }
};
window.__dev = { Tablet, Setup, mtpInfo, log: ui.log };
