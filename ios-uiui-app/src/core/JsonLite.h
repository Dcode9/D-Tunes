#pragma once

#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace dtunes::ui {

// Minimal dependency-free JSON value for fast Emscripten builds.
class JsonValue {
    public:
    enum class Type : uint8_t {
        Null = 0,
        Bool,
        Number,
        String,
        Array,
        Object,
    };

    using Array = std::vector<JsonValue>;
    using Object = std::vector<std::pair<std::string, JsonValue>>;

    JsonValue() = default;
    JsonValue(std::nullptr_t) {}
    JsonValue(bool value) : type_(Type::Bool), bool_(value) {}
    JsonValue(int value) : type_(Type::Number), number_(static_cast<double>(value)) {}
    JsonValue(int64_t value) : type_(Type::Number), number_(static_cast<double>(value)) {}
    JsonValue(uint32_t value) : type_(Type::Number), number_(static_cast<double>(value)) {}
    JsonValue(size_t value) : type_(Type::Number), number_(static_cast<double>(value)) {}
    JsonValue(double value) : type_(Type::Number), number_(value) {}
    JsonValue(const char *value) : type_(Type::String), string_(value ? value : "") {}
    JsonValue(std::string value) : type_(Type::String), string_(std::move(value)) {}
    JsonValue(std::string_view value) : type_(Type::String), string_(value) {}
    JsonValue(Array value) : type_(Type::Array), array_(std::move(value)) {}
    JsonValue(Object value) : type_(Type::Object), object_(std::move(value)) {}

    static JsonValue makeArray() {
        return JsonValue(Array{});
    }

    static JsonValue makeObject() {
        return JsonValue(Object{});
    }

    Type type() const {
        return type_;
    }

    bool isNull() const {
        return type_ == Type::Null;
    }

    bool isBool() const {
        return type_ == Type::Bool;
    }

    bool isNumber() const {
        return type_ == Type::Number;
    }

    bool isString() const {
        return type_ == Type::String;
    }

    bool isArray() const {
        return type_ == Type::Array;
    }

    bool isObject() const {
        return type_ == Type::Object;
    }

    bool asBool(bool fallback = false) const {
        return type_ == Type::Bool ? bool_ : fallback;
    }

    double asNumber(double fallback = 0.0) const {
        return type_ == Type::Number ? number_ : fallback;
    }

    int64_t asInt(int64_t fallback = 0) const {
        return type_ == Type::Number ? static_cast<int64_t>(number_) : fallback;
    }

    const std::string &asString() const {
        return string_;
    }

    std::string asStringOr(std::string_view fallback) const {
        return type_ == Type::String ? string_ : std::string(fallback);
    }

    const Array &asArray() const {
        return array_;
    }

    Array &mutableArray();

    const Object &asObject() const {
        return object_;
    }

    Object &mutableObject();

    const JsonValue *find(std::string_view key) const;
    JsonValue *find(std::string_view key);

    bool getBool(std::string_view key, bool fallback = false) const;
    double getNumber(std::string_view key, double fallback = 0.0) const;
    int64_t getInt(std::string_view key, int64_t fallback = 0) const;
    std::string getString(std::string_view key, std::string_view fallback = {}) const;
    const Array *getArray(std::string_view key) const;
    const Object *getObject(std::string_view key) const;

    void set(std::string key, JsonValue value);
    void push(JsonValue value);

    // Parses a UTF-8 JSON document. Returns std::nullopt on syntax error and optionally sets errorOut.
    static std::optional<JsonValue> parse(std::string_view input, std::string *errorOut = nullptr);

    // Serializes this value into compact UTF-8 JSON.
    std::string dump() const;

    // Appends a JSON-escaped quoted string to `out`.
    static void appendEscapedString(std::string &out, std::string_view value);

    private:
    Type type_ = Type::Null;
    bool bool_ = false;
    double number_ = 0.0;
    std::string string_;
    Array array_;
    Object object_;
};

// Lightweight JSON object builder for fire-and-forget bridge payloads.
class JsonObjectBuilder {
    public:
    JsonObjectBuilder &set(std::string key, JsonValue value) {
        value_.set(std::move(key), std::move(value));
        return *this;
    }

    JsonObjectBuilder &setNull(std::string key) {
        value_.set(std::move(key), JsonValue(nullptr));
        return *this;
    }

    JsonObjectBuilder &setBool(std::string key, bool value) {
        value_.set(std::move(key), JsonValue(value));
        return *this;
    }

    JsonObjectBuilder &setNumber(std::string key, double value) {
        value_.set(std::move(key), JsonValue(value));
        return *this;
    }

    JsonObjectBuilder &setInt(std::string key, int64_t value) {
        value_.set(std::move(key), JsonValue(value));
        return *this;
    }

    JsonObjectBuilder &setString(std::string key, std::string value) {
        value_.set(std::move(key), JsonValue(std::move(value)));
        return *this;
    }

    JsonValue build() const {
        return value_;
    }

    std::string dump() const {
        return value_.dump();
    }

    private:
    JsonValue value_ = JsonValue::makeObject();
};

} // namespace dtunes::ui
