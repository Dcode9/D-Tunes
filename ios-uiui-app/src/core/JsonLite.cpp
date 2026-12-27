#include "core/JsonLite.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>

namespace dtunes::ui {
namespace {

constexpr int kMaxJsonDepth = 64;

void appendUtf8(std::string &out, uint32_t codePoint) {
    if (codePoint <= 0x7Fu) {
        out.push_back(static_cast<char>(codePoint));
    } else if (codePoint <= 0x7FFu) {
        out.push_back(static_cast<char>(0xC0u | (codePoint >> 6)));
        out.push_back(static_cast<char>(0x80u | (codePoint & 0x3Fu)));
    } else if (codePoint <= 0xFFFFu) {
        out.push_back(static_cast<char>(0xE0u | (codePoint >> 12)));
        out.push_back(static_cast<char>(0x80u | ((codePoint >> 6) & 0x3Fu)));
        out.push_back(static_cast<char>(0x80u | (codePoint & 0x3Fu)));
    } else if (codePoint <= 0x10FFFFu) {
        out.push_back(static_cast<char>(0xF0u | (codePoint >> 18)));
        out.push_back(static_cast<char>(0x80u | ((codePoint >> 12) & 0x3Fu)));
        out.push_back(static_cast<char>(0x80u | ((codePoint >> 6) & 0x3Fu)));
        out.push_back(static_cast<char>(0x80u | (codePoint & 0x3Fu)));
    } else {
        // Replacement character U+FFFD
        out.append("\xEF\xBF\xBD", 3);
    }
}

int hexDigitValue(char ch) {
    if (ch >= '0' && ch <= '9') {
        return ch - '0';
    }
    if (ch >= 'a' && ch <= 'f') {
        return 10 + (ch - 'a');
    }
    if (ch >= 'A' && ch <= 'F') {
        return 10 + (ch - 'A');
    }
    return -1;
}

class JsonParser final {
    public:
    explicit JsonParser(std::string_view input) : input_(input) {}

    std::optional<JsonValue> parseDocument(std::string *errorOut) {
        // Strip optional UTF-8 BOM.
        if (input_.size() >= 3 && static_cast<unsigned char>(input_[0]) == 0xEF &&
            static_cast<unsigned char>(input_[1]) == 0xBB &&
            static_cast<unsigned char>(input_[2]) == 0xBF) {
            pos_ = 3;
        }
        skipWhitespace();
        auto value = parseValue(0);
        if (!value) {
            if (errorOut) {
                *errorOut = error_;
            }
            return std::nullopt;
        }
        skipWhitespace();
        if (pos_ != input_.size()) {
            fail("Unexpected trailing characters");
            if (errorOut) {
                *errorOut = error_;
            }
            return std::nullopt;
        }
        return value;
    }

    private:
    bool fail(const char *message) {
        if (error_.empty()) {
            char buf[160];
            std::snprintf(buf, sizeof(buf), "%s at offset %zu", message, pos_);
            error_ = buf;
        }
        return false;
    }

    void skipWhitespace() {
        while (pos_ < input_.size()) {
            const char ch = input_[pos_];
            if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') {
                ++pos_;
            } else {
                break;
            }
        }
    }

    bool consumeLiteral(std::string_view literal) {
        if (input_.substr(pos_, literal.size()) == literal) {
            pos_ += literal.size();
            return true;
        }
        return false;
    }

    bool parseHex4(uint32_t &out) {
        if (pos_ + 4 > input_.size()) {
            return fail("Incomplete \\uXXXX escape");
        }
        uint32_t value = 0;
        for (int i = 0; i < 4; ++i) {
            const int d = hexDigitValue(input_[pos_ + static_cast<size_t>(i)]);
            if (d < 0) {
                return fail("Invalid hex digit in \\uXXXX escape");
            }
            value = (value << 4) | static_cast<uint32_t>(d);
        }
        pos_ += 4;
        out = value;
        return true;
    }

    std::optional<std::string> parseString() {
        if (pos_ >= input_.size() || input_[pos_] != '"') {
            fail("Expected '\"'");
            return std::nullopt;
        }
        ++pos_;
        std::string result;
        while (pos_ < input_.size()) {
            const unsigned char ch = static_cast<unsigned char>(input_[pos_++]);
            if (ch == '"') {
                return result;
            }
            if (ch < 0x20u) {
                fail("Unescaped control character in string");
                return std::nullopt;
            }
            if (ch != '\\') {
                result.push_back(static_cast<char>(ch));
                continue;
            }
            if (pos_ >= input_.size()) {
                fail("Unterminated escape sequence");
                return std::nullopt;
            }
            const char esc = input_[pos_++];
            switch (esc) {
                case '"':
                    result.push_back('"');
                    break;
                case '\\':
                    result.push_back('\\');
                    break;
                case '/':
                    result.push_back('/');
                    break;
                case 'b':
                    result.push_back('\b');
                    break;
                case 'f':
                    result.push_back('\f');
                    break;
                case 'n':
                    result.push_back('\n');
                    break;
                case 'r':
                    result.push_back('\r');
                    break;
                case 't':
                    result.push_back('\t');
                    break;
                case 'u': {
                    uint32_t unit = 0;
                    if (!parseHex4(unit)) {
                        return std::nullopt;
                    }
                    if (unit >= 0xD800u && unit <= 0xDBFFu) {
                        // Expect low surrogate pair \uDC00..\uDFFF.
                        if (pos_ + 6 <= input_.size() && input_[pos_] == '\\' && input_[pos_ + 1] == 'u') {
                            const size_t savedPos = pos_;
                            pos_ += 2;
                            uint32_t low = 0;
                            if (!parseHex4(low)) {
                                return std::nullopt;
                            }
                            if (low >= 0xDC00u && low <= 0xDFFFu) {
                                const uint32_t codePoint =
                                    0x10000u + (((unit - 0xD800u) << 10) | (low - 0xDC00u));
                                appendUtf8(result, codePoint);
                            } else {
                                // Emit replacement character and rewind second escape so strict parsing handles it.
                                pos_ = savedPos;
                                appendUtf8(result, 0xFFFDu);
                            }
                        } else {
                            // Tolerate lone high surrogate by emitting U+FFFD.
                            appendUtf8(result, 0xFFFDu);
                        }
                    } else if (unit >= 0xDC00u && unit <= 0xDFFFu) {
                        // Tolerate lone low surrogate by emitting U+FFFD.
                        appendUtf8(result, 0xFFFDu);
                    } else {
                        appendUtf8(result, unit);
                    }
                    break;
                }
                default:
                    fail("Invalid escape character");
                    return std::nullopt;
            }
        }
        fail("Unterminated string");
        return std::nullopt;
    }

    std::optional<JsonValue> parseNumber() {
        const size_t start = pos_;
        if (pos_ < input_.size() && input_[pos_] == '-') {
            ++pos_;
        }
        if (pos_ >= input_.size()) {
            fail("Invalid number");
            return std::nullopt;
        }
        if (input_[pos_] == '0') {
            ++pos_;
        } else if (input_[pos_] >= '1' && input_[pos_] <= '9') {
            while (pos_ < input_.size() && input_[pos_] >= '0' && input_[pos_] <= '9') {
                ++pos_;
            }
        } else {
            fail("Invalid number");
            return std::nullopt;
        }
        if (pos_ < input_.size() && input_[pos_] == '.') {
            ++pos_;
            if (pos_ >= input_.size() || input_[pos_] < '0' || input_[pos_] > '9') {
                fail("Invalid fractional part in number");
                return std::nullopt;
            }
            while (pos_ < input_.size() && input_[pos_] >= '0' && input_[pos_] <= '9') {
                ++pos_;
            }
        }
        if (pos_ < input_.size() && (input_[pos_] == 'e' || input_[pos_] == 'E')) {
            ++pos_;
            if (pos_ < input_.size() && (input_[pos_] == '+' || input_[pos_] == '-')) {
                ++pos_;
            }
            if (pos_ >= input_.size() || input_[pos_] < '0' || input_[pos_] > '9') {
                fail("Invalid exponent in number");
                return std::nullopt;
            }
            while (pos_ < input_.size() && input_[pos_] >= '0' && input_[pos_] <= '9') {
                ++pos_;
            }
        }

        const std::string token(input_.substr(start, pos_ - start));
        char *endPtr = nullptr;
        const double value = std::strtod(token.c_str(), &endPtr);
        if (endPtr != token.c_str() + token.size() || !std::isfinite(value)) {
            fail("Number out of finite range");
            return std::nullopt;
        }
        return JsonValue(value);
    }

    std::optional<JsonValue> parseArray(int depth) {
        if (depth >= kMaxJsonDepth) {
            fail("Maximum JSON nesting depth exceeded");
            return std::nullopt;
        }
        ++pos_; // skip '['
        JsonValue::Array arr;
        skipWhitespace();
        if (pos_ < input_.size() && input_[pos_] == ']') {
            ++pos_;
            return JsonValue(std::move(arr));
        }
        while (pos_ < input_.size()) {
            auto element = parseValue(depth + 1);
            if (!element) {
                return std::nullopt;
            }
            arr.push_back(std::move(*element));
            skipWhitespace();
            if (pos_ >= input_.size()) {
                fail("Unterminated array");
                return std::nullopt;
            }
            if (input_[pos_] == ',') {
                ++pos_;
                skipWhitespace();
                continue;
            }
            if (input_[pos_] == ']') {
                ++pos_;
                return JsonValue(std::move(arr));
            }
            fail("Expected ',' or ']' in array");
            return std::nullopt;
        }
        fail("Unterminated array");
        return std::nullopt;
    }

    std::optional<JsonValue> parseObject(int depth) {
        if (depth >= kMaxJsonDepth) {
            fail("Maximum JSON nesting depth exceeded");
            return std::nullopt;
        }
        ++pos_; // skip '{'
        JsonValue obj = JsonValue::makeObject();
        skipWhitespace();
        if (pos_ < input_.size() && input_[pos_] == '}') {
            ++pos_;
            return obj;
        }
        while (pos_ < input_.size()) {
            skipWhitespace();
            auto key = parseString();
            if (!key) {
                return std::nullopt;
            }
            skipWhitespace();
            if (pos_ >= input_.size() || input_[pos_] != ':') {
                fail("Expected ':' after object key");
                return std::nullopt;
            }
            ++pos_;
            skipWhitespace();
            auto val = parseValue(depth + 1);
            if (!val) {
                return std::nullopt;
            }
            obj.set(std::move(*key), std::move(*val));
            skipWhitespace();
            if (pos_ >= input_.size()) {
                fail("Unterminated object");
                return std::nullopt;
            }
            if (input_[pos_] == ',') {
                ++pos_;
                skipWhitespace();
                continue;
            }
            if (input_[pos_] == '}') {
                ++pos_;
                return obj;
            }
            fail("Expected ',' or '}' in object");
            return std::nullopt;
        }
        fail("Unterminated object");
        return std::nullopt;
    }

    std::optional<JsonValue> parseValue(int depth) {
        skipWhitespace();
        if (pos_ >= input_.size()) {
            fail("Unexpected end of input");
            return std::nullopt;
        }
        const char ch = input_[pos_];
        switch (ch) {
            case 'n':
                if (consumeLiteral("null")) {
                    return JsonValue(nullptr);
                }
                fail("Invalid token");
                return std::nullopt;
            case 't':
                if (consumeLiteral("true")) {
                    return JsonValue(true);
                }
                fail("Invalid token");
                return std::nullopt;
            case 'f':
                if (consumeLiteral("false")) {
                    return JsonValue(false);
                }
                fail("Invalid token");
                return std::nullopt;
            case '"': {
                auto s = parseString();
                if (!s) {
                    return std::nullopt;
                }
                return JsonValue(std::move(*s));
            }
            case '[':
                return parseArray(depth);
            case '{':
                return parseObject(depth);
            default:
                if (ch == '-' || (ch >= '0' && ch <= '9')) {
                    return parseNumber();
                }
                fail("Unexpected character");
                return std::nullopt;
        }
    }

    std::string_view input_;
    size_t pos_ = 0;
    std::string error_;
};

void dumpValue(std::string &out, const JsonValue &value, int depth) {
    if (depth > kMaxJsonDepth) {
        out.append("null");
        return;
    }
    switch (value.type()) {
        case JsonValue::Type::Null:
            out.append("null");
            break;
        case JsonValue::Type::Bool:
            out.append(value.asBool() ? "true" : "false");
            break;
        case JsonValue::Type::Number: {
            const double num = value.asNumber();
            if (!std::isfinite(num)) {
                out.append("null");
                break;
            }
            const double truncated = std::trunc(num);
            if (num == truncated && num >= -9007199254740992.0 && num <= 9007199254740992.0) {
                char buf[32];
                const int n = std::snprintf(buf, sizeof(buf), "%.0f", num == 0.0 ? 0.0 : num);
                if (n > 0) {
                    out.append(buf, static_cast<size_t>(n));
                    break;
                }
            }
            char buf[64];
            const int n = std::snprintf(buf, sizeof(buf), "%.17g", num);
            if (n > 0) {
                out.append(buf, static_cast<size_t>(n));
            } else {
                out.append("0");
            }
            break;
        }
        case JsonValue::Type::String:
            JsonValue::appendEscapedString(out, value.asString());
            break;
        case JsonValue::Type::Array: {
            out.push_back('[');
            const auto &arr = value.asArray();
            for (size_t i = 0; i < arr.size(); ++i) {
                if (i > 0) {
                    out.push_back(',');
                }
                dumpValue(out, arr[i], depth + 1);
            }
            out.push_back(']');
            break;
        }
        case JsonValue::Type::Object: {
            out.push_back('{');
            const auto &obj = value.asObject();
            for (size_t i = 0; i < obj.size(); ++i) {
                if (i > 0) {
                    out.push_back(',');
                }
                JsonValue::appendEscapedString(out, obj[i].first);
                out.push_back(':');
                dumpValue(out, obj[i].second, depth + 1);
            }
            out.push_back('}');
            break;
        }
    }
}

} // namespace

JsonValue::Array &JsonValue::mutableArray() {
    if (type_ != Type::Array) {
        type_ = Type::Array;
        string_.clear();
        object_.clear();
        array_.clear();
    }
    return array_;
}

JsonValue::Object &JsonValue::mutableObject() {
    if (type_ != Type::Object) {
        type_ = Type::Object;
        string_.clear();
        array_.clear();
        object_.clear();
    }
    return object_;
}

const JsonValue *JsonValue::find(std::string_view key) const {
    if (type_ != Type::Object) {
        return nullptr;
    }
    for (const auto &entry : object_) {
        if (entry.first == key) {
            return &entry.second;
        }
    }
    return nullptr;
}

JsonValue *JsonValue::find(std::string_view key) {
    if (type_ != Type::Object) {
        return nullptr;
    }
    for (auto &entry : object_) {
        if (entry.first == key) {
            return &entry.second;
        }
    }
    return nullptr;
}

bool JsonValue::getBool(std::string_view key, bool fallback) const {
    const auto *v = find(key);
    return v && v->isBool() ? v->asBool(fallback) : fallback;
}

double JsonValue::getNumber(std::string_view key, double fallback) const {
    const auto *v = find(key);
    return v && v->isNumber() ? v->asNumber(fallback) : fallback;
}

int64_t JsonValue::getInt(std::string_view key, int64_t fallback) const {
    const auto *v = find(key);
    return v && v->isNumber() ? v->asInt(fallback) : fallback;
}

std::string JsonValue::getString(std::string_view key, std::string_view fallback) const {
    const auto *v = find(key);
    return v && v->isString() ? v->asString() : std::string(fallback);
}

const JsonValue::Array *JsonValue::getArray(std::string_view key) const {
    const auto *v = find(key);
    return v && v->isArray() ? &v->asArray() : nullptr;
}

const JsonValue::Object *JsonValue::getObject(std::string_view key) const {
    const auto *v = find(key);
    return v && v->isObject() ? &v->asObject() : nullptr;
}

void JsonValue::set(std::string key, JsonValue value) {
    auto &obj = mutableObject();
    for (auto &entry : obj) {
        if (entry.first == key) {
            entry.second = std::move(value);
            return;
        }
    }
    obj.emplace_back(std::move(key), std::move(value));
}

void JsonValue::push(JsonValue value) {
    mutableArray().push_back(std::move(value));
}

std::optional<JsonValue> JsonValue::parse(std::string_view input, std::string *errorOut) {
    JsonParser parser(input);
    return parser.parseDocument(errorOut);
}

std::string JsonValue::dump() const {
    std::string out;
    out.reserve(64);
    dumpValue(out, *this, 0);
    return out;
}

void JsonValue::appendEscapedString(std::string &out, std::string_view value) {
    out.push_back('"');
    for (const char raw : value) {
        const unsigned char ch = static_cast<unsigned char>(raw);
        switch (ch) {
            case '"':
                out.append("\\\"");
                break;
            case '\\':
                out.append("\\\\");
                break;
            case '\b':
                out.append("\\b");
                break;
            case '\f':
                out.append("\\f");
                break;
            case '\n':
                out.append("\\n");
                break;
            case '\r':
                out.append("\\r");
                break;
            case '\t':
                out.append("\\t");
                break;
            default:
                if (ch < 0x20u) {
                    char buf[7];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned int>(ch));
                    out.append(buf, 6);
                } else {
                    out.push_back(raw);
                }
                break;
        }
    }
    out.push_back('"');
}

} // namespace dtunes::ui
