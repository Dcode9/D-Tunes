#include "WebGL/ShaderSources.h"

namespace ipr::webgl {

const char *const kCommonShader = R"IPR_WGSL(const float kInverseSqrt2 = 0.70710678;
const float kContinuousCornerExpansion = 1.516390;
const float kContinuousCornerInset = kContinuousCornerExpansion - 1.0;
const float kContinuousCornerInverseExpansion = 1.0 / kContinuousCornerExpansion;
const float kContinuousCornerCircularOffset = 1.0 - kContinuousCornerInverseExpansion;
const float kContinuousCornerBlendScale = 1.0 / kContinuousCornerInset;
float saturate(float v){
return clamp(v,0.0,1.0);
}
vec2 saturate(vec2 v){
return clamp(v,vec2(0.0),vec2(1.0));
}
vec3 saturate(vec3 v){
return clamp(v,vec3(0.0),vec3(1.0));
}
vec4 saturate(vec4 v){
return clamp(v,vec4(0.0),vec4(1.0));
}
float fma(float a,float b,float c){
return a * b + c;
}
vec2 fma(vec2 a,vec2 b,vec2 c){
return a * b + c;
}
vec3 fma(vec3 a,vec3 b,vec3 c){
return a * b + c;
}
vec4 fma(vec4 a,vec4 b,vec4 c){
return a * b + c;
}
bool finiteValue(float value){
return(floatBitsToUint(value)& 0x7f800000u)!= 0x7f800000u;
}
bool finite2(vec2 value){
return finiteValue(value.x)&& finiteValue(value.y);
}
float continuousCornerQuartic(float t){
return(((-0.5398552 * t + 1.8142069)* t - 1.9336953)* t + 0.3369532)* t + 0.4460091;
}
float continuousCornerCircularRadius(vec2 u){
vec2 circular = max(kContinuousCornerExpansion * u - kContinuousCornerInset,vec2(0.0));
return kContinuousCornerInverseExpansion * length(circular)+ kContinuousCornerCircularOffset;
}
float continuousCornerCircularSignedOffset(vec2 u){
vec2 circular = max(kContinuousCornerExpansion * u - kContinuousCornerInset,vec2(0.0));
return kContinuousCornerInverseExpansion *(length(circular)- 1.0);
}
float complementaryErrorApprox(float x){
float ax = abs(x);
float t = 1.0 /(1.0 + 0.3275911 * ax);
float poly =
((((1.061405429 * t - 1.453152027)* t + 1.421413741)* t - 0.284496736)* t + 0.254829592)* t;
float tail = poly * exp(-ax * ax);
return x >= 0.0 ? tail:2.0 - tail;
}
float gaussianShadowFalloff(float z){
float clamped = clamp(z,-2.0,2.0);
float erfMag = 1.0 - complementaryErrorApprox(abs(clamped));
float signedErf = clamped >= 0.0 ? erfMag:-erfMag;
return saturate(0.5 - 0.5023498 * signedErf);
}
vec4 iprPosition(vec4 position){
return vec4(position.x,-position.y,position.z,position.w);
}
vec2 stripCorner(int index){
return vec2(float(index & 1),float((index >> 1)& 1));
}
)IPR_WGSL";

const char *const kRoundedClipCoverageShader = R"IPR_WGSL(#ifdef IPR_FRAGMENT
uniform highp sampler2D clipData;
const int kClipTexels = 9;
const int kClipTextureWidth = 1024;
struct RoundedClip{
vec4 bounds;
vec4 radii;
vec4 blendX;
vec4 blendY;
uint index;
bool continuous;
uint maskRegionCount;
vec2 scale;
};
vec4 clipTexel(uint index,int texel){
int t = int(index)* kClipTexels + texel;
return texelFetch(clipData,ivec2(t % kClipTextureWidth,t / kClipTextureWidth),0);
}
RoundedClip loadClip(uint index){
RoundedClip clip;
clip.bounds = clipTexel(index,0);
clip.radii = clipTexel(index,1);
clip.blendX = clipTexel(index,2);
clip.blendY = clipTexel(index,3);
vec4 last = clipTexel(index,8);
clip.index = index;
clip.continuous = last.x != 0.0;
clip.maskRegionCount = uint(last.y);
clip.scale = last.zw;
return clip;
}
float boxDistance(vec2 p,vec2 halfSize,vec4 radii){
vec2 sideRadii =(p.x > 0.0)? radii.wz:radii.xy;
float cornerRadius =(p.y > 0.0)? sideRadii.y:sideRadii.x;
vec2 q = abs(p)-(halfSize - cornerRadius);
float interior = max(q.x,q.y);
vec2 outside = max(q,vec2(0.0));
return((interior > 0.0)? length(outside):interior)- cornerRadius;
}
float continuousBoxValue(vec2 p,vec2 halfSize,float radius,vec2 blend){
float expandedRadius = kContinuousCornerExpansion * radius;
vec2 q = abs(p)- halfSize + expandedRadius;
if(min(q.x,q.y)<= 0.0){
return max(q.x,q.y)- expandedRadius;
}
vec2 u = q / expandedRadius;
float t = min(u.x,u.y)/ max(u.x,u.y);
float value = length(u)- 1.0 /(1.0 - t * t * continuousCornerQuartic(t));
float axisWeight =(u.y > u.x)? blend.x:blend.y;
if(axisWeight > 0.0){
value = mix(value,continuousCornerCircularSignedOffset(u),axisWeight);
}
return expandedRadius * value;
}
float unevenCornerCoverage(vec2 q,RoundedClip clip,int corner,vec2 signVec,vec2 pixelFootprint){
vec2 expandedRadius = kContinuousCornerExpansion * max(vec2(clip.radii[corner]),0.5 * pixelFootprint);
vec2 u = max((signVec * q - clip.bounds.zw + expandedRadius)/ expandedRadius,vec2(0.0));
float largest = max(u.x,u.y);
float tau =(largest > 0.0)? saturate(min(u.x,u.y)/ largest):0.0;
float continuous =(length(u)+ 1.0)- 1.0 /(1.0 - tau * tau * continuousCornerQuartic(tau));
float circular = continuousCornerCircularRadius(u);
float axisWeight =(u.y > u.x)? clip.blendX[corner]:clip.blendY[corner];
float signedField = mix(continuous,circular,axisWeight)- 1.0;
float footprint = max(fwidth(signedField + 1.0),1e-4);
return saturate(0.5 - signedField / footprint);
}
float unevenContinuousCoverage(vec2 q,RoundedClip clip){
vec2 pixelFootprint = fwidth(q);
float coverage = unevenCornerCoverage(q,clip,0,vec2(-1.0,-1.0),pixelFootprint);
coverage = min(coverage,unevenCornerCoverage(q,clip,1,vec2(-1.0,1.0),pixelFootprint));
coverage = min(coverage,unevenCornerCoverage(q,clip,2,vec2(1.0,1.0),pixelFootprint));
coverage = min(coverage,unevenCornerCoverage(q,clip,3,vec2(1.0,-1.0),pixelFootprint));
return coverage;
}
bool insideMaskRegion(vec2 q,RoundedClip clip){
for(uint region = 0u;region < clip.maskRegionCount;region += 1u){
vec4 bounds = clipTexel(clip.index,4 + int(region));
if(all(greaterThanEqual(q,bounds.xy))&& all(lessThan(q,bounds.zw))){
return true;
}
}
return false;
}
float roundedClipTerm(vec2 p,RoundedClip clip,bool allowsContinuous){
vec2 q =(p - clip.bounds.xy)* clip.scale;
if(allowsContinuous && clip.continuous && any(notEqual(clip.radii,vec4(clip.radii.x)))){
float coverage = unevenContinuousCoverage(q,clip);
if(insideMaskRegion(q,clip)){
return 1.0;
}
return coverage;
}
int corner =(q.x > 0.0)?((q.y > 0.0)? 2:3):((q.y > 0.0)? 1:0);
float radius = clip.radii[corner];
vec2 blend = vec2(clip.blendX[corner],clip.blendY[corner]);
bool continuous = allowsContinuous && clip.continuous && radius > 0.0 && !all(greaterThanEqual(blend,vec2(1.0)));
float value = continuous
? continuousBoxValue(q,clip.bounds.zw,radius,blend)
:boxDistance(q,clip.bounds.zw,vec4(radius));
float footprint = max(fwidth(value),1e-6);
if(insideMaskRegion(q,clip)){
return 1.0;
}
return saturate(0.5 - value / footprint);
}
float roundedClipCoverage(vec2 p,uint offset,uint count){
float coverage = 1.0;
for(uint index = 0u;index < count;index += 1u){
coverage *= roundedClipTerm(p,loadClip(offset + index),true);
}
return coverage;
}
#endif
)IPR_WGSL";

const char *const kSamplingShader = R"IPR_WGSL(#ifdef IPR_FRAGMENT
vec2 clampUVToSampleRect(vec2 uv,vec4 sampleRect,vec2 textureSize){
vec2 halfTexel = 0.5 / textureSize;
vec2 lo = sampleRect.xy + halfTexel;
vec2 hi = sampleRect.zw - halfTexel;
return clamp(uv,min(lo,hi),max(lo,hi));
}
#endif
)IPR_WGSL";

const char *const kAnalyticImageShader = R"IPR_WGSL(#ifdef IPR_FRAGMENT
float circleImageCoverage(vec2 uv){
float radius = length(uv);
return saturate((1.0 - radius)/ max(fwidth(radius),1e-4)+ 0.5);
}
float supercircleImageCoverage(vec2 uv,vec2 blend){
vec2 p = abs(uv);
float largest = max(p.x,p.y);
float t =(largest > 0.0)? saturate(min(p.x,p.y)/ largest):0.0;
float continuous = length(p)+ 1.0 - 1.0 /(1.0 - t * t * continuousCornerQuartic(t));
float circular = continuousCornerCircularRadius(p);
float axisWeight =(p.y > p.x)? blend.x:blend.y;
float signedField = mix(continuous,circular,axisWeight)- 1.0;
float footprint = max(fwidth(signedField + 1.0),1e-4);
return saturate(0.5 - signedField / footprint);
}
#endif
)IPR_WGSL";

const char *const kColorOperationShader = R"IPR_WGSL(#ifdef IPR_FRAGMENT
const uint kColorOperationModulate = 0u;
const uint kColorOperationMatrix3x3 = 1u;
const uint kColorOperationMatrix3x3Bias = 2u;
const uint kColorOperationMatrix3x3BiasAlphaScale = 3u;
const uint kColorOperationMatrix4x4Bias = 4u;
const uint kColorOperationMatrix4x4BiasPremultiplied = 5u;
const float kColorOperationMinimumAlpha = 1e-4;
vec3 multiplyColorMatrix3x3(vec3 inputRGB,vec4 c0,vec4 c1,vec4 c2){
return c0.rgb * inputRGB.r + c1.rgb * inputRGB.g + c2.rgb * inputRGB.b;
}
vec4 multiplyColorMatrix4x4(vec4 inputColor,vec4 c0,vec4 c1,vec4 c2,vec4 c3,vec4 c4){
return c0 * inputColor.r + c1 * inputColor.g + c2 * inputColor.b + c3 * inputColor.a + c4;
}
vec4 colorOperation(vec4 color,vec4 columns[5],uint operation){
vec4 c0 = columns[0];
vec4 c1 = columns[1];
vec4 c2 = columns[2];
vec4 c3 = columns[3];
vec4 c4 = columns[4];
if(operation == kColorOperationMatrix3x3){
return vec4(multiplyColorMatrix3x3(color.rgb,c0,c1,c2),color.a);
}
if(operation == kColorOperationMatrix3x3Bias || operation == kColorOperationMatrix3x3BiasAlphaScale){
vec3 rgb = multiplyColorMatrix3x3(color.rgb,c0,c1,c2)+ c4.rgb * color.a;
return vec4(rgb,color.a);
}
if(operation == kColorOperationMatrix4x4Bias){
vec3 straight = color.rgb / max(color.a,kColorOperationMinimumAlpha);
vec4 mapped = multiplyColorMatrix4x4(vec4(straight,color.a),c0,c1,c2,c3,c4);
float alpha = saturate(mapped.a);
return vec4(mapped.rgb * alpha,alpha);
}
if(operation == kColorOperationMatrix4x4BiasPremultiplied){
vec4 mapped = multiplyColorMatrix4x4(color,c0,c1,c2,c3,c4);
return vec4(mapped.rgb,saturate(mapped.a));
}
return color;
}
#endif
)IPR_WGSL";

const char *const kCompositeShader = R"IPR_WGSL(#ifndef IPR_VARIANT
#define IPR_VARIANT 4u
#endif
#ifndef IPR_SOLID
#define IPR_SOLID 0
#endif
const uint kCompositePlain = 0u;
const uint kCompositeEdgeAntialiased = 1u;
const uint kCompositeCircularClip = 2u;
const uint kCompositeContinuousClip = 3u;
const uint kCompositeGeneral = 4u;
#ifdef IPR_VERTEX
layout(location = 0)in vec4 inAtlasRect;
layout(location = 1)in vec4 inSampleRect;
layout(location = 2)in vec4 inPositionRect;
layout(location = 3)in vec4 inPieceRect;
layout(location = 4)in vec4 inPixelMap;
layout(location = 5)in vec4 inEdgeCoverage;
layout(location = 6)in vec4 inTint;
layout(location = 7)in vec2 inLocalSize;
layout(location = 8)in float inOpacity;
layout(location = 9)in uint inClipOffset;
layout(location = 10)in uint inClipCount;
flat out vec4 vAtlasRect;
flat out vec4 vSampleRect;
flat out vec4 vPixelMap;
flat out vec4 vEdgeCoverage;
flat out vec4 vTint;
flat out vec2 vLocalSize;
flat out float vOpacity;
flat out uint vClipOffset;
flat out uint vClipCount;
void passInstance(){
vAtlasRect = inAtlasRect;
vSampleRect = inSampleRect;
vPixelMap = inPixelMap;
vEdgeCoverage = inEdgeCoverage;
vTint = inTint;
vLocalSize = inLocalSize;
vOpacity = inOpacity;
vClipOffset = inClipOffset;
vClipCount = inClipCount;
}
#ifndef IPR_CUSTOM_VERTEX
void main(){
vec2 corner = stripCorner(gl_VertexID);
vec2 t = vec2((corner.x > 0.5)? inPieceRect.z:inPieceRect.x,(corner.y > 0.5)? inPieceRect.w:inPieceRect.y);
gl_Position = iprPosition(vec4(mix(inPositionRect.xy,inPositionRect.zw,t),0.0,1.0));
passInstance();
}
#endif
#endif
#ifdef IPR_FRAGMENT
flat in vec4 vAtlasRect;
flat in vec4 vSampleRect;
flat in vec4 vPixelMap;
flat in vec4 vEdgeCoverage;
flat in vec4 vTint;
flat in vec2 vLocalSize;
flat in float vOpacity;
flat in uint vClipOffset;
flat in uint vClipCount;
uniform sampler2D sourceTexture;
layout(location = 0)out vec4 fragColor;
float edgeAntialiasingCoverage(vec2 p,vec2 size,vec4 edges,vec2 footprint){
vec2 extent = 0.5 * max(footprint,vec2(1e-6));
vec2 low = p - extent;
vec2 high = p + extent;
float infinity = 3.402823466e38;
vec2 minEdge = vec2((edges.x >= 0.0)? edges.x:-infinity,(edges.y >= 0.0)? edges.y:-infinity);
vec2 maxEdge = vec2((edges.z >= 0.0)?(size.x - edges.z):infinity,(edges.w >= 0.0)?(size.y - edges.w):infinity);
vec2 covered = saturate((min(high,maxEdge)- max(low,minEdge))/(2.0 * extent));
return covered.x * covered.y;
}
vec4 drawColor(){
return vec4(vTint.rgb * vOpacity,vOpacity);
}
float compositeCoverageOf(vec2 t,vec2 localSize,vec4 edgeCoverage,uint clipOffset,uint clipCount){
vec2 local = t * localSize;
float coverage = 1.0;
if(IPR_VARIANT == kCompositeCircularClip){
coverage = roundedClipTerm(local,loadClip(clipOffset),false);
}else if(IPR_VARIANT == kCompositeContinuousClip){
coverage = roundedClipTerm(local,loadClip(clipOffset),true);
}else if(IPR_VARIANT == kCompositeGeneral){
vec2 footprint = fwidth(local);
coverage = roundedClipCoverage(local,clipOffset,clipCount);
if(any(greaterThanEqual(edgeCoverage,vec4(0.0)))){
coverage *= edgeAntialiasingCoverage(local,localSize,edgeCoverage,footprint);
}
}else if(IPR_VARIANT == kCompositeEdgeAntialiased){
coverage = edgeAntialiasingCoverage(local,localSize,edgeCoverage,fwidth(local));
}
return coverage;
}
float compositeCoverage(vec2 t){
return compositeCoverageOf(t,vLocalSize,vEdgeCoverage,vClipOffset,vClipCount);
}
vec2 compositePosition(){
return(gl_FragCoord.xy - vPixelMap.xy)* vPixelMap.zw;
}
#ifdef IPR_COMPOSITE_MAIN
void main(){
vec2 t = compositePosition();
vec4 color;
#if IPR_SOLID
color = vAtlasRect;
#else
vec2 size = vec2(textureSize(sourceTexture,0));
vec2 uv = clampUVToSampleRect(mix(vAtlasRect.xy,vAtlasRect.zw,t),vSampleRect,size);
color = texture(sourceTexture,uv);
#endif
if(IPR_VARIANT == kCompositePlain){
fragColor = color * drawColor();
return;
}
fragColor = color *(drawColor()* compositeCoverage(t));
}
#endif
#endif
)IPR_WGSL";

const char *const kShadowCompositeShader = R"IPR_WGSL(const uint kShadowSolid = 0u;
const uint kShadowPath = 1u;
const uint kShadowRectangle = 2u;
const uint kShadowRounded = 3u;
const uint kShadowSourceNone = 0u;
const uint kShadowSourceRectangle = 1u;
const uint kShadowSourceCircular = 2u;
layout(std140)uniform ShadowParameters{
vec4 color;
vec4 coefficients[2];
vec4 sourceRect;
uint kind;
uint inverted;
uint punchout;
uint sourceKind;
vec4 sourceParameters;
vec4 meshTransform;
}shadow;
#ifdef IPR_VERTEX
#ifdef IPR_SHADOW_MESH
layout(location = 11)in vec2 inMeshPosition;
layout(location = 12)in vec2 inMeshPrimary;
layout(location = 13)in vec2 inMeshSource;
out vec2 vPrimary;
out vec2 vSource;
void main(){
gl_Position = iprPosition(vec4(inMeshPosition * shadow.meshTransform.xy + shadow.meshTransform.zw,0.0,1.0));
vPrimary = inMeshPrimary;
vSource = inMeshSource;
passInstance();
}
#endif
#endif
#ifdef IPR_FRAGMENT
uniform sampler2D shadowSource;
uniform sampler2D gaussianTexture;
float roundedShadowCoverage(vec2 coordinate){
float radius = length(coordinate);
float t = saturate(min(coordinate.x,coordinate.y)/ max(coordinate.x,coordinate.y));
vec4 a = shadow.coefficients[0];
vec4 b = shadow.coefficients[1];
float polynomial =(((a.x * t + a.y)* t + a.z)* t + a.w)* t + b.x;
float smoothStepWeight = t * t *(3.0 - 2.0 * t);
float signedOffset =(radius - 1.0 - radius *(t * t)* polynomial)*(b.y + smoothStepWeight * b.z);
return gaussianShadowFalloff(signedOffset);
}
float shadowSourceCoverage(vec2 uv){
if(shadow.sourceKind == kShadowSourceRectangle){
vec2 coverage = saturate((1.0 - abs(uv))/ max(fwidth(uv),vec2(1e-4))+ 0.5);
return coverage.x * coverage.y;
}
if(shadow.sourceKind == kShadowSourceCircular){
return circleImageCoverage(uv);
}
return supercircleImageCoverage(uv,shadow.sourceParameters.xy);
}
float gaussianLookup(vec2 uv){
return textureLod(gaussianTexture,uv,0.0).r;
}
#ifndef IPR_SHADOW_MESH
void main(){
vec2 t = compositePosition();
vec2 uv = mix(vAtlasRect.xy,vAtlasRect.zw,t);
float coverage = compositeCoverage(t);
float rectangle = gaussianLookup(uv);
float path = texture(sourceTexture,uv).r;
vec2 sourceUV = mix(shadow.sourceRect.xy,shadow.sourceRect.zw,t);
float sourceMask = texture(shadowSource,sourceUV).r;
float mask = 1.0;
if(shadow.kind == kShadowRectangle){
mask = rectangle;
}else if(shadow.kind == kShadowRounded){
mask = roundedShadowCoverage(uv);
}else if(shadow.kind == kShadowPath){
mask = path;
}
if(shadow.inverted != 0u){
mask = 1.0 - mask;
}
vec4 color = shadow.color * vOpacity * mask;
if(shadow.punchout != 0u){
float original =(shadow.sourceKind == kShadowSourceNone)? sourceMask:shadowSourceCoverage(sourceUV);
color *= 1.0 - original;
}
fragColor = color * coverage;
}
#else
in vec2 vPrimary;
in vec2 vSource;
void main(){
vec2 t = compositePosition();
float coverage = compositeCoverageOf(t,vLocalSize,vEdgeCoverage,vClipOffset,vClipCount);
float primary =(shadow.kind == kShadowRectangle)
? gaussianLookup(vPrimary)
:roundedShadowCoverage(vPrimary);
float source = shadowSourceCoverage(vSource);
vec4 color = shadow.color * vOpacity * primary *(1.0 - source);
fragColor = color * coverage;
}
#endif
#endif
)IPR_WGSL";

const char *const kCompositeColorMatrixShader = R"IPR_WGSL(layout(std140)uniform ColorMatrixDrawParameters{
vec4 columns[5];
uint operation;
}colorMatrix;
#ifdef IPR_FRAGMENT
void main(){
vec2 t = compositePosition();
vec2 size = vec2(textureSize(sourceTexture,0));
vec2 uv = clampUVToSampleRect(mix(vAtlasRect.xy,vAtlasRect.zw,t),vSampleRect,size);
vec4 color = texture(sourceTexture,uv);
vec4 result = colorOperation(color,colorMatrix.columns,colorMatrix.operation)* drawColor();
fragColor = result * compositeCoverage(t);
}
#endif
)IPR_WGSL";

const char *const kCompositeGradientShader = R"IPR_WGSL(layout(std140)uniform GradientDrawParameters{
vec4 coordinates;
uint function;
float noiseScale;
}gradient;
#ifdef IPR_FRAGMENT
const uint kGradientRadial = 1u;
const uint kGradientConic = 2u;
const float kHalfPi = 1.57079632679;
const float kInverseTwoPi = 0.15915494309;
uniform sampler2D noiseTexture;
void main(){
vec2 t = compositePosition();
vec2 unit = mix(vAtlasRect.xy,vAtlasRect.zw,t);
vec4 c = gradient.coordinates;
float x = dot(unit - c.xy,c.zw);
if(gradient.function == kGradientRadial){
vec2 point = mix(c.xy,c.zw,unit);
x = sqrt(dot(point,point)+ 1e-6);
}else if(gradient.function == kGradientConic){
float a = mix(-1.0,1.0,unit.x)- c.z;
float b = mix(1.0,-1.0,unit.y)+ c.w;
vec2 point = vec2(c.x * a - c.y * b,c.y * a + c.x * b);
float angle =(point.x == 0.0)?((point.y < 0.0)? -kHalfPi:kHalfPi):atan(point.y,point.x);
x = 0.5 - angle * kInverseTwoPi;
}
vec4 color = textureLod(sourceTexture,vec2(x,0.5),0.0);
vec4 result = color *(drawColor()* compositeCoverage(t));
if(gradient.noiseScale != 0.0){
uvec2 pixel = uvec2(gl_FragCoord.xy);
vec4 n =(texelFetch(noiseTexture,ivec2(pixel % uvec2(32u)),0)- vec4(0.5))* gradient.noiseScale;
vec3 rgb = n.rgb * result.a + result.rgb;
float alpha = saturate(((result.a > 0.0 && result.a < 1.0)? n.a:0.0)+ result.a);
bool inSDR = all(greaterThanEqual(result.rgb,vec3(0.0)))&& all(lessThanEqual(result.rgb,vec3(result.a)));
result = vec4(inSDR ? clamp(rgb,vec3(0.0),vec3(alpha)):max(rgb,vec3(0.0)),alpha);
}
fragColor = result;
}
#endif
)IPR_WGSL";

const char *const kCompositeMaskShader = R"IPR_WGSL(layout(std140)uniform LayerMaskParameters{
vec4 transform;
vec4 sampleRect;
uint inverts;
}layerMask;
#ifdef IPR_FRAGMENT
uniform sampler2D maskTexture;
void main(){
vec2 t = compositePosition();
vec2 uv = mix(vAtlasRect.xy,vAtlasRect.zw,t);
vec2 size = vec2(textureSize(sourceTexture,0));
vec4 color = texture(sourceTexture,clampUVToSampleRect(uv,vSampleRect,size));
vec2 maskSize = vec2(textureSize(maskTexture,0));
vec2 maskUV = clampUVToSampleRect(uv * layerMask.transform.xy + layerMask.transform.zw,layerMask.sampleRect,maskSize);
float alpha = texture(maskTexture,maskUV).a;
if(layerMask.inverts != 0u){
alpha = 1.0 - alpha;
}
fragColor = color *(drawColor()* compositeCoverage(t))* alpha;
}
#endif
)IPR_WGSL";

const char *const kSDFElementShader = R"IPR_WGSL(struct SDFFieldInput{
vec4 atlasRectPx;
vec4 sampleRectPx;
vec2 frameMin;
vec2 frameMax;
vec4 elementMatrix;
vec2 elementOffset;
vec2 halfSize;
vec4 radii;
vec4 gradientMatrix;
vec2 blend;
float ovalization;
int perCorner;
int inlined;
int present;
ivec2 padding;
};
#ifdef IPR_FRAGMENT
vec3 sdfCorner(vec2 p,vec2 halfSize,float radius,vec2 blend){
float absRadius = abs(radius);
float extent = absRadius * kContinuousCornerExpansion;
float inset = mix(extent,absRadius,max(blend.x,blend.y));
vec2 q = p - halfSize + inset;
vec2 u = abs(max(vec2(0.0),(p - halfSize + extent)/ extent));
float magnitude = length(u);
float hi = max(u.x,u.y);
float lo = min(u.x,u.y);
float t =(hi > 0.0)? saturate(lo / hi):0.0;
float continuous = magnitude + 1.0 - 1.0 /(1.0 - t * t * saturate(magnitude)* continuousCornerQuartic(t));
float circular = continuousCornerCircularRadius(u);
float alongX = mix(continuous,circular,blend.x);
float alongY = mix(continuous,circular,blend.y);
float axisSign =(u.y > u.x)? 1.0:-1.0;
float contourOffset = mix(alongX,alongY,saturate(0.5 - axisSign + axisSign * t))- 1.0;
vec2 outside = max(vec2(0.0),q);
float squared = dot(outside,outside);
vec2 gradient =(q.x > q.y)? vec2(1.0,0.0):vec2(0.0,1.0);
if(squared > 0.0){
vec2 normal = outside / sqrt(squared);
if(normal.x + normal.y > 0.0){
gradient = normal;
}
}
float distance = min(max(q.x,q.y),0.0)+ extent * contourOffset;
return vec3(distance,gradient);
}
vec3 sdfBox(vec2 p,vec2 halfSize){
vec2 q = abs(p)- halfSize;
vec2 signs = vec2((p.x >= 0.0)? 1.0:-1.0,(p.y >= 0.0)? 1.0:-1.0);
vec2 axis =(q.x > q.y)? vec2(1.0,0.0):vec2(0.0,1.0);
return vec3(max(q.x,q.y),axis * signs);
}
vec3 sdfPerCornerShape(vec2 p,vec2 halfSize,vec4 radii){
vec4 means =(vec4(radii.x,radii.y,radii.w,radii.x)+ vec4(radii.y,radii.w,radii.z,radii.z))* 0.5;
vec4 sides = mix(
vec4(1.0),
saturate((kContinuousCornerExpansion + vec4(halfSize,halfSize)/ means)* kContinuousCornerBlendScale),
lessThan(means,vec4(0.0))
);
vec2 quadrantSigns[4]= vec2[4](
vec2(1.0,1.0),
vec2(-1.0,1.0),
vec2(1.0,-1.0),
vec2(-1.0,-1.0)
);
vec2 cornerBlends[4]= vec2[4](
vec2(sides.x,sides.w),
vec2(sides.x,sides.y),
vec2(sides.z,sides.w),
vec2(sides.z,sides.y)
);
vec3 best = sdfCorner(p,halfSize,radii.x,cornerBlends[0]);
for(int index = 1;index < 4;++index){
vec2 signVec = quadrantSigns[index];
vec3 candidate = sdfCorner(p * signVec,halfSize,radii[index],cornerBlends[index]);
if(candidate.x > best.x){
best = vec3(candidate.x,candidate.yz * signVec);
}
}
return best;
}
vec4 sdfElementTexel(
vec2 p,
vec2 halfSize,
vec4 radii,
vec2 blend,
bool perCorner,
float ovalization,
vec4 gradientMatrix,
bool box
){
vec3 shape;
if(box){
shape = sdfBox(p,halfSize);
}else if(!perCorner){
shape = sdfCorner(abs(p),halfSize,radii.x,blend);
shape = vec3(shape.x,shape.yz * vec2((p.x >= 0.0)? 1.0:-1.0,(p.y >= 0.0)? 1.0:-1.0));
}else{
shape = sdfPerCornerShape(p,halfSize,radii);
}
vec2 ellipse = vec2(p.x,halfSize.x * p.y / max(halfSize.y,1e-6));
float ellipseSquared = dot(ellipse,ellipse);
vec2 radial =(ellipseSquared > 0.0)?(ellipse * inversesqrt(ellipseSquared)):shape.yz;
vec2 mixed = mix(shape.yz,radial,ovalization);
float mixedSquared = dot(mixed,mixed);
vec2 normalized =(mixedSquared > 0.0)?(mixed * inversesqrt(mixedSquared)):shape.yz;
vec2 gradient = vec2(
gradientMatrix.x * normalized.x + gradientMatrix.y * normalized.y,
gradientMatrix.z * normalized.x + gradientMatrix.w * normalized.y
);
return vec4(shape.x,gradient,1.0);
}
vec4 sdfUnion(vec4 source,vec4 destination,float smoothness){
if(destination.w < 0.5){
return vec4(source.xyz,1.0);
}
vec2 normalDiff = source.yz - destination.yz;
float opposition = min(1.0,0.25 * dot(normalDiff,normalDiff));
float k = 1.5 * smoothness * opposition;
if(k <= 1e-5){
return(source.x <= destination.x)? vec4(source.xyz,1.0):vec4(destination.xyz,1.0);
}
float h = max(k - abs(source.x - destination.x),0.0)/ k;
float distance = min(source.x,destination.x)-(1.0 / 6.0)* k * h * h * h;
float halfH2 = 0.5 * h * h;
float sourceWeight =(source.x <= destination.x)?(1.0 - halfH2):halfH2;
return vec4(distance,mix(destination.yz,source.yz,sourceWeight),1.0);
}
vec4 sdfSubtraction(vec4 source,vec4 destination,float smoothness){
if(destination.w < 0.5){
return vec4(0.0);
}
float cutDist = -source.x;
vec2 cutGrad = -source.yz;
vec2 normalSum = source.yz + destination.yz;
float opposition = min(1.0,0.25 * dot(normalSum,normalSum));
float k = 1.5 * smoothness * opposition;
if(k <= 1e-5){
return(destination.x >= cutDist)? vec4(destination.xyz,1.0):vec4(cutDist,cutGrad,1.0);
}
float h = max(k - abs(destination.x - cutDist),0.0)/ k;
float distance = max(destination.x,cutDist)+(1.0 / 6.0)* k * h * h * h;
float halfH2 = 0.5 * h * h;
float destWeight =(destination.x >= cutDist)?(1.0 - halfH2):halfH2;
return vec4(distance,mix(cutGrad,destination.yz,destWeight),1.0);
}
vec4 sdfFieldTexel(SDFFieldInput field,sampler2D surface,vec2 pixel){
if(field.inlined != 0){
vec2 p = vec2(dot(field.elementMatrix.xz,pixel),dot(field.elementMatrix.yw,pixel))+ field.elementOffset;
return sdfElementTexel(
p,
field.halfSize,
field.radii,
field.blend,
field.perCorner != 0,
field.ovalization,
field.gradientMatrix,
false
);
}
vec2 position = mix(field.atlasRectPx.xy,field.atlasRectPx.zw,(pixel - field.frameMin)/(field.frameMax - field.frameMin));
vec2 size = vec2(textureSize(surface,0));
vec2 clamped = clamp(position,field.sampleRectPx.xy + 0.5,field.sampleRectPx.zw - 0.5);
return texture(surface,clamped / size);
}
#endif
)IPR_WGSL";

const char *const kSDFEffectShader = R"IPR_WGSL(struct SDFGlassDisplacementUniforms{
SDFFieldInput field;
vec4 parameters;
vec2 rotation;
};
struct SDFKeyFillHighlightUniforms{
SDFFieldInput field;
vec4 first;
vec4 second;
vec2 firstDirection;
vec2 secondDirection;
vec4 firstColor;
vec4 secondColor;
float curvature;
float effectOffset;
int normalizesDistance;
};
struct SDFDiffuseKeyFillHighlightUniforms{
SDFFieldInput field;
vec4 key;
vec4 fill;
vec4 diffuseKey;
vec4 diffuseFill;
vec4 keyColor;
vec4 fillColor;
vec2 keyDirection;
float curvature;
float effectOffset;
int normalizesDistance;
};
struct SDFVisualizationUniforms{
SDFFieldInput field;
float frequency;
float effectOffset;
};
#ifdef IPR_FRAGMENT
struct NormalizedSDFField{
vec2 gradient;
float depth;
float width;
bool valid;
};
struct HighlightLightSpec{
float height;
float cosineSpread;
float bias;
vec2 direction;
bool usesStepCurvature;
};
const float kSDFEpsilon = 1e-4;
const float kFlatDiagonalInset = 1.0 - 0.70710678;
vec4 effectTexel(SDFFieldInput field,sampler2D surface,vec2 pixel){
if(field.present != 0){
return sdfFieldTexel(field,surface,pixel);
}
return vec4(0.0);
}
NormalizedSDFField normalizeSDFField(vec4 texel,float effectOffset,bool normalizesDistance){
float lengthSquared = dot(texel.yz,texel.yz);
bool valid = texel.w > 0.5 && lengthSquared > 1e-8;
float inverseLength = valid ? inversesqrt(lengthSquared):0.0;
float scale = normalizesDistance ? inverseLength:1.0;
float depth = scale * -(texel.x + effectOffset);
float width = max(fwidth(depth),1e-4);
return NormalizedSDFField(texel.yz * inverseLength,depth,width,valid);
}
float evaluateHighlightLobe(NormalizedSDFField sampleField,HighlightLightSpec light,float curvature){
if(sampleField.depth <= -sampleField.width || light.height <= 1e-4){
return 0.0;
}
float t = saturate(sampleField.depth / light.height);
float radial = light.usesStepCurvature ? mix((t < 1.0)? 1.0:0.0,1.0 - t,curvature):(1.0 - t);
float edgeEnvelope =
saturate(sampleField.depth / sampleField.width + 0.5)*
saturate((light.height - sampleField.depth)/ sampleField.width + 0.5);
float angular = saturate(
(dot(light.direction,sampleField.gradient)- light.cosineSpread)/ max(1.0 - light.cosineSpread,kSDFEpsilon)
);
return radial * edgeEnvelope * angular;
}
float applyHighlightBias(float lobe,float bias){
float denominator = max((1.0 - lobe)* bias + 1.0,kSDFEpsilon);
return lobe / denominator;
}
vec4 sdfGlassDisplacementColor(vec4 texel,SDFGlassDisplacementUniforms u){
float height = max(u.parameters.x,1e-4);
float curvature = u.parameters.y;
float depth = -(texel.x + u.parameters.z);
float mask = depth - u.parameters.w;
float width = max(fwidth(mask),1e-4);
float coverage = saturate(mask / width + 0.5)* texel.w;
float t = saturate(depth / height);
float circularProfile = sqrt(max(0.0,1.0 -(1.0 - t)*(1.0 - t)));
float flatProfile = 1.0 -((t < 1.0)? kFlatDiagonalInset:0.0);
float magnitude = mix(flatProfile,circularProfile,curvature);
vec2 rotation = u.rotation;
vec2 rotated = vec2(
rotation.x * texel.y - rotation.y * texel.z,
rotation.y * texel.y + rotation.x * texel.z
);
vec2 displacement = rotated *(1.0 - magnitude)* saturate((height - depth)/ width + 0.5);
return vec4(displacement,coverage,1.0);
}
vec4 sdfKeyFillHighlightColor(vec4 texel,SDFKeyFillHighlightUniforms u){
NormalizedSDFField sampleField = normalizeSDFField(texel,u.effectOffset,u.normalizesDistance != 0);
if(!sampleField.valid){
discard;
}
HighlightLightSpec primary = HighlightLightSpec(u.first.x,u.first.y,u.first.z,u.firstDirection,true);
HighlightLightSpec secondary = HighlightLightSpec(u.second.x,u.second.y,u.second.z,u.secondDirection,true);
float firstLobe = evaluateHighlightLobe(sampleField,primary,u.curvature);
float secondLobe = evaluateHighlightLobe(sampleField,secondary,u.curvature);
if(firstLobe + secondLobe < kSDFEpsilon){
discard;
}
return applyHighlightBias(firstLobe,primary.bias)* u.firstColor +
applyHighlightBias(secondLobe,secondary.bias)* u.secondColor;
}
vec4 sdfDiffuseKeyFillHighlightColor(vec4 texel,SDFDiffuseKeyFillHighlightUniforms u){
NormalizedSDFField sampleField = normalizeSDFField(texel,u.effectOffset,u.normalizesDistance != 0);
if(!sampleField.valid){
discard;
}
vec2 keyDir = u.keyDirection;
HighlightLightSpec keySpec = HighlightLightSpec(u.key.x,u.key.y,u.key.z,keyDir,true);
HighlightLightSpec fillSpec = HighlightLightSpec(u.fill.x,u.fill.y,u.fill.z,-keyDir,true);
HighlightLightSpec diffuseKeySpec = HighlightLightSpec(u.diffuseKey.x,u.diffuseKey.y,u.diffuseKey.z,keyDir,false);
HighlightLightSpec diffuseFillSpec = HighlightLightSpec(u.diffuseFill.x,u.diffuseFill.y,u.diffuseFill.z,-keyDir,false);
float keyLobe = evaluateHighlightLobe(sampleField,keySpec,u.curvature);
float fillLobe = evaluateHighlightLobe(sampleField,fillSpec,u.curvature);
float diffuseKeyLobe = evaluateHighlightLobe(sampleField,diffuseKeySpec,u.curvature);
float diffuseFillLobe = evaluateHighlightLobe(sampleField,diffuseFillSpec,u.curvature);
if(keyLobe + fillLobe + diffuseKeyLobe + diffuseFillLobe < kSDFEpsilon){
discard;
}
float keyResponse =
applyHighlightBias(keyLobe,keySpec.bias)+ applyHighlightBias(diffuseKeyLobe,diffuseKeySpec.bias);
float fillResponse =
applyHighlightBias(fillLobe,fillSpec.bias)+ applyHighlightBias(diffuseFillLobe,diffuseFillSpec.bias);
return keyResponse * u.keyColor + fillResponse * u.fillColor;
}
vec4 sdfVisualizationColor(vec4 texel,SDFVisualizationUniforms u){
float distance = texel.x + u.effectOffset;
float band = fract(abs(distance)* u.frequency)* 0.5 + 0.5;
vec2 gradientColor = texel.yz * 0.5 + 0.5;
return vec4(gradientColor * band,(distance < 0.0)? 0.5:1.0,1.0);
}
#ifdef IPR_SDF_EFFECT_KIND
#if IPR_SDF_EFFECT_KIND == 0
layout(std140)uniform SDFEffectParameters{
SDFGlassDisplacementUniforms effect;
};
#define IPR_SDF_EFFECT_COLOR(texel) sdfGlassDisplacementColor(texel, effect)
#elif IPR_SDF_EFFECT_KIND == 1
layout(std140)uniform SDFEffectParameters{
SDFKeyFillHighlightUniforms effect;
};
#define IPR_SDF_EFFECT_COLOR(texel) sdfKeyFillHighlightColor(texel, effect)
#elif IPR_SDF_EFFECT_KIND == 2
layout(std140)uniform SDFEffectParameters{
SDFDiffuseKeyFillHighlightUniforms effect;
};
#define IPR_SDF_EFFECT_COLOR(texel) sdfDiffuseKeyFillHighlightColor(texel, effect)
#else
layout(std140)uniform SDFEffectParameters{
SDFVisualizationUniforms effect;
};
#define IPR_SDF_EFFECT_COLOR(texel) sdfVisualizationColor(texel, effect)
#endif
#endif
#endif
)IPR_WGSL";

const char *const kCompositeSDFEffectShader = R"IPR_WGSL(#ifdef IPR_FRAGMENT
layout(std140)uniform SDFInputSize{
vec2 sdfInputSize;
};
void main(){
vec2 t = compositePosition();
vec2 pixel = mix(vAtlasRect.xy,vAtlasRect.zw,t)* sdfInputSize;
float coverage = vOpacity * compositeCoverage(t);
vec4 color = IPR_SDF_EFFECT_COLOR(effectTexel(effect.field,sourceTexture,pixel));
fragColor = color *(vec4(vTint.rgb,1.0)* coverage);
}
#endif
)IPR_WGSL";

const char *const kSDFFieldShader = R"IPR_WGSL(#ifdef IPR_SDF_ELEMENT
layout(std140)uniform SDFElementUniforms{
vec4 radii;
vec4 gradientMatrix;
vec2 halfSize;
vec2 blend;
vec2 targetSize;
float ovalization;
float smoothness;
int perCorner;
int box;
}element;
#ifdef IPR_VERTEX
layout(location = 0)in vec2 inPosition;
layout(location = 1)in vec2 inCoordinate;
out vec2 vCoordinate;
void main(){
gl_Position = iprPosition(vec4(
inPosition.x / element.targetSize.x * 2.0 - 1.0,
1.0 - inPosition.y / element.targetSize.y * 2.0,
0.0,
1.0
));
vCoordinate = inCoordinate;
}
#endif
#ifdef IPR_FRAGMENT
in vec2 vCoordinate;
uniform sampler2D destination;
layout(location = 0)out vec4 fragColor;
vec4 elementTexel(){
return sdfElementTexel(
vCoordinate,
element.halfSize,
element.radii,
element.blend,
element.perCorner != 0,
element.ovalization,
element.gradientMatrix,
element.box != 0
);
}
void main(){
#if defined(IPR_SDF_ELEMENT_UNION)
fragColor = sdfUnion(elementTexel(),texelFetch(destination,ivec2(gl_FragCoord.xy),0),element.smoothness);
#elif defined(IPR_SDF_ELEMENT_SUBTRACTION)
fragColor = sdfSubtraction(elementTexel(),texelFetch(destination,ivec2(gl_FragCoord.xy),0),element.smoothness);
#else
fragColor = elementTexel();
#endif
}
#endif
#else
#ifdef IPR_VERTEX
void main(){
gl_Position = iprPosition(vec4(stripCorner(gl_VertexID)* 2.0 - 1.0,0.0,1.0));
}
#endif
#ifdef IPR_FRAGMENT
uniform sampler2D surface;
layout(location = 0)out vec4 fragColor;
void main(){
fragColor = IPR_SDF_EFFECT_COLOR(effectTexel(effect.field,surface,gl_FragCoord.xy));
}
#endif
#endif
)IPR_WGSL";

const char *const kProjectionShader = R"IPR_WGSL(layout(std140)uniform ProjectionParameters{
uint roundedClipCount;
uint clipOffset;
vec4 inverseX;
vec4 inverseY;
vec4 inverseW;
vec4 sourceFrame;
vec4 atlasRect;
vec4 sampleRect;
vec4 clipRect;
vec2 drawableSize;
}u;
#ifdef IPR_VERTEX
void main(){
gl_Position = iprPosition(vec4(stripCorner(gl_VertexID)* 2.0 - 1.0,0.0,1.0));
}
#endif
#ifdef IPR_FRAGMENT
uniform sampler2D sourceTexture;
layout(location = 0)out vec4 fragColor;
bool projectSample(vec2 p,out vec2 uv){
vec3 pixel = vec3(p,1.0);
float w = dot(u.inverseW.xyz,pixel);
vec2 local = vec2(dot(u.inverseX.xyz,pixel),dot(u.inverseY.xyz,pixel))/ w;
uv = mix(u.atlasRect.xy,u.atlasRect.zw,(local - u.sourceFrame.xy)/(u.sourceFrame.zw - u.sourceFrame.xy));
if(!finite2(uv)){
uv = u.atlasRect.xy;
}
return w > 0.0 && w <= 1e6 && finite2(local)&& all(lessThan(p,u.drawableSize))&& all(greaterThanEqual(p,u.clipRect.xy))&&
all(lessThan(p,u.clipRect.zw))&& all(greaterThanEqual(local,u.sourceFrame.xy))&& all(lessThan(local,u.sourceFrame.zw));
}
void main(){
vec2 position = gl_FragCoord.xy;
vec2 uv;
bool valid = projectSample(position,uv);
vec2 dx = dFdx(uv);
vec2 dy = dFdy(uv);
uv = clampUVToSampleRect(uv,u.sampleRect,vec2(textureSize(sourceTexture,0)));
vec4 value = textureGrad(sourceTexture,uv,dx,dy);
vec3 pixel = vec3(position,1.0);
float divisor = dot(u.inverseW.xyz,pixel);
vec2 local = vec2(dot(u.inverseX.xyz,pixel),dot(u.inverseY.xyz,pixel))/ divisor - u.sourceFrame.xy;
vec2 extent = u.sourceFrame.zw - u.sourceFrame.xy;
local = finite2(local)? clamp(local,-extent,2.0 * extent):vec2(0.0);
float coverage = roundedClipCoverage(local,u.clipOffset,u.roundedClipCount);
fragColor = valid ? value * coverage:vec4(0.0);
}
#endif
)IPR_WGSL";

const char *const kMeshDrawShader = R"IPR_WGSL(layout(std140)uniform MeshParameters{
vec4 matrix[4];
vec4 textureClamp;
vec4 clipPlanes[4];
uint clipPlaneCount;
}u;
#ifdef IPR_VERTEX
layout(location = 0)in vec4 inPosition;
layout(location = 1)in vec2 inTexcoord;
out vec2 vTexcoord;
void main(){
mat4 matrix = mat4(u.matrix[0],u.matrix[1],u.matrix[2],u.matrix[3]);
gl_Position = iprPosition(matrix * inPosition);
vTexcoord = inTexcoord;
}
#endif
#ifdef IPR_FRAGMENT
in vec2 vTexcoord;
uniform sampler2D sourceTexture;
layout(location = 0)out vec4 fragColor;
void main(){
vec2 texcoord = clamp(vTexcoord,u.textureClamp.xy,u.textureClamp.zw);
vec4 value = texture(sourceTexture,texcoord);
bool inside = true;
for(uint index = 0u;index < u.clipPlaneCount;index++){
vec4 plane = u.clipPlanes[index];
inside = inside && plane.x * gl_FragCoord.x + plane.y * gl_FragCoord.y + plane.z >= 0.0;
}
fragColor = inside ? value:vec4(0.0);
}
#endif
)IPR_WGSL";

const char *const kCornerMaskShader = R"IPR_WGSL(#ifdef IPR_CORNER_SAVE
#ifdef IPR_VERTEX
layout(location = 0)in vec4 inClipRect;
layout(location = 1)in ivec2 inOffset;
flat out ivec2 vOffset;
void main(){
vec2 corner = stripCorner(gl_VertexID);
gl_Position = iprPosition(vec4(mix(inClipRect.xy,inClipRect.zw,corner),0.0,1.0));
vOffset = inOffset;
}
#endif
#ifdef IPR_FRAGMENT
uniform sampler2D destination;
flat in ivec2 vOffset;
layout(location = 0)out vec4 fragColor;
void main(){
fragColor = texelFetch(destination,ivec2(gl_FragCoord.xy)- vOffset,0);
}
#endif
#else
layout(std140)uniform CornerMaskParameters{
vec4 projection;
vec2 blend;
uint continuous;
uint clampsCoordinates;
}parameters;
#ifdef IPR_VERTEX
layout(location = 0)in vec2 inPosition;
layout(location = 1)in vec2 inCoordinate;
layout(location = 2)in vec2 inSavedCoordinate;
out vec2 vCoordinate;
out vec2 vSavedCoordinate;
void main(){
gl_Position = iprPosition(vec4(inPosition * parameters.projection.xy + parameters.projection.zw,0.0,1.0));
vCoordinate = inCoordinate;
vSavedCoordinate = inSavedCoordinate;
}
#endif
#ifdef IPR_FRAGMENT
uniform sampler2D saved;
in vec2 vCoordinate;
in vec2 vSavedCoordinate;
layout(location = 0)out vec4 fragColor;
float cornerImageCoverage(vec2 coordinate){
vec2 uv =(parameters.clampsCoordinates != 0u)? clamp(coordinate,vec2(-1.0),vec2(0.0)):coordinate;
float circle = circleImageCoverage(uv);
float continuous = supercircleImageCoverage(uv,parameters.blend);
return(parameters.continuous != 0u)? continuous:circle;
}
vec4 savedTexel(vec2 coordinate){
ivec2 size = textureSize(saved,0);
return texelFetch(saved,clamp(ivec2(floor(coordinate)),ivec2(0),size - 1),0);
}
void main(){
#ifdef IPR_CORNER_MULTIPLY
fragColor = vec4(cornerImageCoverage(vCoordinate));
#else
float coverage = cornerImageCoverage(vCoordinate);
fragColor = savedTexel(vSavedCoordinate)*(1.0 - coverage);
#endif
}
#endif
#endif
)IPR_WGSL";

const char *const kFiltersShader = R"IPR_WGSL(#define IPR_FILTER_COLOR_MATRIX 0
#define IPR_FILTER_OPACITY_PAIR 1
#define IPR_FILTER_ALPHA_THRESHOLD 2
#define IPR_FILTER_ALPHA_SMOOTH_THRESHOLD 3
#define IPR_FILTER_DISPLACEMENT_MAP 4
#define IPR_FILTER_VIBRANT_COLOR_MATRIX 5
#define IPR_FILTER_LUMINANCE_CURVE_MAP 6
#define IPR_FILTER_CHROMATIC_ABERRATION 7
#define IPR_FILTER_LUMINANCE_COLOR_MAP 8
#define IPR_FILTER_LUMINANCE_CURVE_COLOR_MATRIX 9
struct InputRegion{
vec4 atlasRect;
vec4 sampleRect;
vec2 frameMin;
vec2 frameMax;
};
struct LuminanceCurveMapValues{
InputRegion inputRegion;
vec4 coefficients;
float amount;
};
#if IPR_FILTER_KIND == IPR_FILTER_COLOR_MATRIX
layout(std140)uniform FilterParameters{
InputRegion inputRegion;
vec4 columns[5];
vec4 color;
uint operation;
}colorMatrix;
#elif IPR_FILTER_KIND == IPR_FILTER_OPACITY_PAIR
layout(std140)uniform FilterParameters{
InputRegion inputRegion;
float amount;
float transparentAmount;
}opacityPair;
#elif IPR_FILTER_KIND == IPR_FILTER_ALPHA_THRESHOLD
layout(std140)uniform FilterParameters{
InputRegion inputRegion;
vec4 color;
float amount;
}alphaThreshold;
#elif IPR_FILTER_KIND == IPR_FILTER_ALPHA_SMOOTH_THRESHOLD
layout(std140)uniform FilterParameters{
InputRegion inputRegion;
vec4 color;
float start;
float inverseRange;
float amount;
}smoothThreshold;
#elif IPR_FILTER_KIND == IPR_FILTER_DISPLACEMENT_MAP
layout(std140)uniform FilterParameters{
InputRegion inputRegion;
vec4 mapAtlasRect;
vec4 mapSampleRect;
vec2 mapFrameMin;
vec2 mapFrameMax;
vec2 amount;
int hasMap;
}displacement;
#elif IPR_FILTER_KIND == IPR_FILTER_VIBRANT_COLOR_MATRIX
layout(std140)uniform FilterParameters{
InputRegion inputRegion;
vec4 coverageAtlasRect;
vec4 coverageSampleRect;
vec2 coverageFrameMin;
vec2 coverageFrameMax;
vec4 red;
vec4 green;
vec4 blue;
vec4 alpha;
vec4 bias;
float clampLimit;
int preservesHue;
int hasCoverage;
}vibrant;
#elif IPR_FILTER_KIND == IPR_FILTER_LUMINANCE_CURVE_MAP
layout(std140)uniform FilterParameters{
LuminanceCurveMapValues curve;
}luminanceCurveMap;
#elif IPR_FILTER_KIND == IPR_FILTER_CHROMATIC_ABERRATION
layout(std140)uniform FilterParameters{
InputRegion inputRegion;
vec4 bounds;
vec4 domain;
vec2 redOffset;
vec2 greenOffset;
vec2 blueOffset;
int extendsEdges;
}aberration;
#elif IPR_FILTER_KIND == IPR_FILTER_LUMINANCE_COLOR_MAP
layout(std140)uniform FilterParameters{
InputRegion inputRegion;
vec4 addColor;
float amount;
float overlayOpacity;
uint hasColorMap;
}luminanceColorMap;
#else
layout(std140)uniform FilterParameters{
LuminanceCurveMapValues curve;
vec4 columns[5];
vec4 color;
uint operation;
vec2 outputScale;
}curveMatrix;
#endif
#ifdef IPR_VERTEX
#if IPR_FILTER_KIND == IPR_FILTER_LUMINANCE_CURVE_COLOR_MATRIX
void main(){
vec2 corner = vec2(float(gl_VertexID & 1),1.0 - float((gl_VertexID >> 1)& 1));
gl_Position = iprPosition(vec4(vec2(-1.0,1.0)+ vec2(2.0,-2.0)* corner * curveMatrix.outputScale,0.0,1.0));
}
#else
void main(){
gl_Position = iprPosition(vec4(stripCorner(gl_VertexID)* 2.0 - 1.0,0.0,1.0));
}
#endif
#endif
#ifdef IPR_FRAGMENT
uniform sampler2D inputTexture;
uniform sampler2D secondaryTexture;
layout(location = 0)out vec4 fragColor;
vec2 inputLocal(InputRegion region,vec2 position){
return(position - region.frameMin)/(region.frameMax - region.frameMin);
}
vec2 inputUV(InputRegion region,vec2 local,vec2 size){
return clampUVToSampleRect(mix(region.atlasRect.xy,region.atlasRect.zw,local),region.sampleRect,size);
}
vec4 sampleInput(InputRegion region,vec2 position){
vec2 local = inputLocal(region,position);
vec2 size = vec2(textureSize(inputTexture,0));
vec4 color = textureLod(inputTexture,inputUV(region,clamp(local,vec2(0.0),vec2(1.0)),size),0.0);
return(all(greaterThanEqual(local,vec2(0.0)))&& all(lessThan(local,vec2(1.0))))? color:vec4(0.0);
}
vec4 applyLuminanceCurve(vec4 c,vec4 coefficients,float amount){
const float divisionFloor = 1e-6;
vec3 rgb = c.rgb / max(c.a,divisionFloor);
float luma = saturate(dot(rgb,vec3(0.2126,0.7152,0.0722)));
float mapped = saturate(((luma * coefficients.x + coefficients.y)* luma + coefficients.z)* luma + coefficients.w);
rgb = mix(rgb,vec3(mapped),vec3(amount));
return vec4(rgb * c.a,c.a);
}
#if IPR_FILTER_KIND == IPR_FILTER_COLOR_MATRIX
vec4 filterColor(vec2 position){
vec4 color = sampleInput(colorMatrix.inputRegion,position);
return colorOperation(color,colorMatrix.columns,colorMatrix.operation)* colorMatrix.color;
}
#elif IPR_FILTER_KIND == IPR_FILTER_OPACITY_PAIR
vec4 filterColor(vec2 position){
vec4 color = sampleInput(opacityPair.inputRegion,position);
if(opacityPair.amount > opacityPair.transparentAmount){
return vec4(0.0);
}
return color *((1.0 - opacityPair.amount)/(1.0 - opacityPair.amount * color.a));
}
#elif IPR_FILTER_KIND == IPR_FILTER_ALPHA_THRESHOLD
float thresholdEdgeAbove(float p,float q,float amount){
float hi = max(p,q);
float lo = min(p,q);
if(hi == lo){
return(hi > amount)? 1.0:0.0;
}
return saturate((hi - amount)/(hi - lo));
}
float thresholdCoverage(float topLeft,float topRight,float bottomLeft,float bottomRight,float amount){
bool aboveTL = topLeft > amount;
bool aboveTR = topRight > amount;
bool aboveBL = bottomLeft > amount;
bool aboveBR = bottomRight > amount;
int count = int(aboveTL)+ int(aboveTR)+ int(aboveBL)+ int(aboveBR);
if(count == 0){
return 0.0;
}
if(count == 4){
return 1.0;
}
float top = thresholdEdgeAbove(topLeft,topRight,amount);
float bottom = thresholdEdgeAbove(bottomLeft,bottomRight,amount);
float left = thresholdEdgeAbove(topLeft,bottomLeft,amount);
float right = thresholdEdgeAbove(topRight,bottomRight,amount);
if(count == 1){
if(aboveTL){
return 0.5 * top * left;
}
if(aboveTR){
return 0.5 * top * right;
}
if(aboveBL){
return 0.5 * left * bottom;
}
return 0.5 * right * bottom;
}
if(count == 3){
if(!aboveTL){
return 1.0 - 0.5 *(1.0 - top)*(1.0 - left);
}
if(!aboveTR){
return 1.0 - 0.5 *(1.0 - top)*(1.0 - right);
}
if(!aboveBL){
return 1.0 - 0.5 *(1.0 - left)*(1.0 - bottom);
}
return 1.0 - 0.5 *(1.0 - right)*(1.0 - bottom);
}
if(aboveTL == aboveTR){
return 0.5 *(left + right);
}
if(aboveTL == aboveBL){
return 0.5 *(top + bottom);
}
return 0.5;
}
vec4 filterColor(vec2 position){
InputRegion region = alphaThreshold.inputRegion;
vec2 frameSize = region.frameMax - region.frameMin;
vec2 local =(position - region.frameMin)/ frameSize;
if(any(lessThan(local,vec2(0.0)))|| any(greaterThanEqual(local,vec2(1.0)))){
return vec4(0.0);
}
vec2 size = vec2(textureSize(inputTexture,0));
vec2 pixel = floor(position);
float alpha[4];
for(int corner = 0;corner < 4;corner += 1){
vec2 cornerPosition = pixel + vec2(float(corner & 1),float(corner >> 1));
vec2 cornerLocal =(cornerPosition - region.frameMin)/ frameSize;
vec2 uv = mix(region.atlasRect.xy,region.atlasRect.zw,clamp(cornerLocal,vec2(0.0),vec2(1.0)));
alpha[corner]= textureLod(inputTexture,clampUVToSampleRect(uv,region.sampleRect,size),0.0).a;
}
return alphaThreshold.color * thresholdCoverage(alpha[0],alpha[1],alpha[2],alpha[3],alphaThreshold.amount);
}
#elif IPR_FILTER_KIND == IPR_FILTER_ALPHA_SMOOTH_THRESHOLD
float smoothThresholdBias(float x,float k){
return x /(k *(1.0 - x)+ 1.0);
}
float smoothThresholdGain(float t,float amount){
if(amount <= 0.0){
return(t > 0.5)? 1.0:0.0;
}
if(amount >= 1.0){
return(t > 0.0 && t < 1.0)? 0.5:0.0;
}
float k = 1.0 / amount - 2.0;
if(t < 0.5){
return 0.5 * smoothThresholdBias(2.0 * t,k);
}
return 1.0 - 0.5 * smoothThresholdBias(2.0 - 2.0 * t,k);
}
vec4 filterColor(vec2 position){
float alpha = sampleInput(smoothThreshold.inputRegion,position).a;
float t = saturate((alpha - smoothThreshold.start)* smoothThreshold.inverseRange);
return smoothThreshold.color * smoothThresholdGain(t,smoothThreshold.amount);
}
#elif IPR_FILTER_KIND == IPR_FILTER_DISPLACEMENT_MAP
vec4 filterColor(vec2 p){
if(displacement.hasMap == 0 ||
any(lessThan(p,displacement.mapFrameMin))||
any(greaterThanEqual(p,displacement.mapFrameMax))){
return vec4(0.0);
}
vec2 mapLocal =(p - displacement.mapFrameMin)/(displacement.mapFrameMax - displacement.mapFrameMin);
vec2 mapUV = clampUVToSampleRect(
mix(displacement.mapAtlasRect.xy,displacement.mapAtlasRect.zw,mapLocal),
displacement.mapSampleRect,
vec2(textureSize(secondaryTexture,0))
);
vec4 vector = textureLod(secondaryTexture,mapUV,0.0);
if(!(finiteValue(vector.r)&& finiteValue(vector.g)&& finiteValue(vector.b))|| vector.b < 1.0 / 255.0){
return vec4(0.0);
}
vec2 samplePosition = p + displacement.amount * clamp(vector.rg,vec2(-1.0),vec2(1.0));
vec2 size = vec2(textureSize(inputTexture,0));
vec2 uv = inputUV(displacement.inputRegion,inputLocal(displacement.inputRegion,samplePosition),size);
return textureLod(inputTexture,uv,0.0)* saturate(vector.b);
}
#elif IPR_FILTER_KIND == IPR_FILTER_VIBRANT_COLOR_MATRIX
vec4 filterColor(vec2 position){
const float divisionFloor = 1e-6;
vec4 d = sampleInput(vibrant.inputRegion,position);
vec4 source = vec4(d.rgb / max(d.a,divisionFloor),d.a);
vec4 mapped = vec4(
dot(vibrant.red,source),
dot(vibrant.green,source),
dot(vibrant.blue,source),
dot(vibrant.alpha,source)
)+ vibrant.bias;
float alpha = saturate(mapped.a);
float sourceAlpha = 1.0;
if(vibrant.hasCoverage != 0){
vec2 local =(position - vibrant.coverageFrameMin)/(vibrant.coverageFrameMax - vibrant.coverageFrameMin);
bool inside = all(greaterThanEqual(local,vec2(0.0)))&& all(lessThan(local,vec2(1.0)));
vec2 uv = mix(vibrant.coverageAtlasRect.xy,vibrant.coverageAtlasRect.zw,clamp(local,vec2(0.0),vec2(1.0)));
float coverage = textureLod(
secondaryTexture,
clampUVToSampleRect(uv,vibrant.coverageSampleRect,vec2(textureSize(secondaryTexture,0))),
0.0
).a;
sourceAlpha = inside ? coverage:0.0;
}
vec4 r = vec4(mapped.rgb * alpha,alpha)* sourceAlpha;
if(vibrant.clampLimit > 0.0){
vec3 rgb = r.rgb / max(r.a,divisionFloor);
if(vibrant.preservesHue != 0){
float peak = max(max(rgb.x,rgb.y),rgb.z);
if(peak > vibrant.clampLimit){
rgb *= vibrant.clampLimit / peak;
}
}else{
rgb = clamp(rgb,vec3(-0.75),vec3(vibrant.clampLimit));
}
r = vec4(rgb * r.a,r.a);
}
return r;
}
#elif IPR_FILTER_KIND == IPR_FILTER_LUMINANCE_CURVE_MAP
vec4 filterColor(vec2 position){
LuminanceCurveMapValues curve = luminanceCurveMap.curve;
return applyLuminanceCurve(sampleInput(curve.inputRegion,position),curve.coefficients,curve.amount);
}
#elif IPR_FILTER_KIND == IPR_FILTER_CHROMATIC_ABERRATION
vec4 sampleShiftedChannel(vec2 position,vec2 offset){
vec2 readPosition = position - offset;
vec2 low = aberration.bounds.xy + vec2(0.5);
vec2 high = aberration.bounds.zw - vec2(0.5);
bool inside =(aberration.extendsEdges != 0)||
(all(greaterThanEqual(readPosition,low))&& all(lessThanEqual(readPosition,high)));
if(!inside){
return vec4(0.0);
}
if(aberration.extendsEdges != 0){
readPosition = clamp(readPosition,low,high);
}
vec2 size = vec2(textureSize(inputTexture,0));
vec4 sampleColor = textureLod(
inputTexture,
inputUV(aberration.inputRegion,inputLocal(aberration.inputRegion,readPosition),size),
0.0
);
return vec4(sampleColor.rgb / max(sampleColor.a,1e-6),sampleColor.a);
}
vec4 filterColor(vec2 position){
vec2 boundsMin = aberration.bounds.xy;
vec2 boundsMax = aberration.bounds.zw;
vec2 low = min(min(aberration.redOffset,aberration.greenOffset),min(aberration.blueOffset,vec2(0.0)));
vec2 high = max(max(aberration.redOffset,aberration.greenOffset),max(aberration.blueOffset,vec2(0.0)));
if(any(lessThanEqual(boundsMax,boundsMin))||
any(lessThan(position,boundsMin + low))||
any(greaterThanEqual(position,boundsMax + high))||
any(lessThan(position,aberration.domain.xy))||
any(greaterThanEqual(position,aberration.domain.zw))){
return vec4(0.0);
}
vec4 redSample = sampleShiftedChannel(position,aberration.redOffset);
vec4 greenSample = sampleShiftedChannel(position,aberration.greenOffset);
vec4 blueSample = sampleShiftedChannel(position,aberration.blueOffset);
float alpha =(redSample.a + greenSample.a + blueSample.a)*(1.0 / 3.0);
return vec4(alpha * vec3(redSample.r,greenSample.g,blueSample.b),alpha);
}
#elif IPR_FILTER_KIND == IPR_FILTER_LUMINANCE_COLOR_MAP
vec4 selfOverlayBoost(vec4 base,float boostOpacity){
if(boostOpacity <= 0.0 || base.a <= 1e-6){
return base;
}
float dstAlpha = base.a;
float srcAlpha = dstAlpha * boostOpacity;
vec3 straight = base.rgb / dstAlpha;
vec3 darkBranch = 2.0 * straight * straight;
vec3 lightBranch = 1.0 - 2.0 *(1.0 - straight)*(1.0 - straight);
vec3 blended = mix(darkBranch,lightBranch,step(vec3(0.5),straight));
float outAlpha = srcAlpha + dstAlpha *(1.0 - srcAlpha);
float unblendedWeight = dstAlpha *(1.0 - srcAlpha)+ srcAlpha *(1.0 - dstAlpha);
vec3 outRGB = straight * unblendedWeight + blended *(dstAlpha * srcAlpha);
return vec4(outRGB,outAlpha);
}
vec4 filterColor(vec2 position){
if(luminanceColorMap.hasColorMap == 0u){
return vec4(0.0);
}
vec4 surface = sampleInput(luminanceColorMap.inputRegion,position);
float luma = dot(surface.rgb,vec3(0.2126,0.7152,0.0722));
float mapped = textureLod(secondaryTexture,vec2(luma,0.5),0.0).r;
vec4 tint = saturate(vec4(vec3(mapped),1.0)+ luminanceColorMap.addColor)* luminanceColorMap.amount;
vec4 base = tint + surface *(1.0 - tint.a);
return selfOverlayBoost(base,luminanceColorMap.overlayOpacity);
}
#else
vec4 filterColor(vec2 position){
LuminanceCurveMapValues curve = curveMatrix.curve;
vec4 value = applyLuminanceCurve(sampleInput(curve.inputRegion,position),curve.coefficients,curve.amount);
return colorOperation(saturate(value),curveMatrix.columns,curveMatrix.operation)* curveMatrix.color;
}
#endif
void main(){
fragColor = filterColor(gl_FragCoord.xy);
}
#endif
)IPR_WGSL";

const char *const kBlurShader = R"IPR_WGSL(#ifndef IPR_BLUR_SOURCE
layout(std140)uniform BlurVertexUniforms{
vec4 projection;
vec2 textureScale;
vec2 sourceTextureScale;
}vertexUniforms;
layout(std140)uniform BlurFragmentUniforms{
vec4 offsetPairs[4];
vec4 weight[2];
vec4 color;
float divide;
float edrScale;
int pairCount;
int hasCenter;
}u;
#else
struct BlurInputRegion{
vec4 atlasRect;
vec4 sampleRect;
vec2 frameMin;
vec2 frameMax;
};
layout(std140)uniform BlurSourceUniforms{
BlurInputRegion inputRegion;
ivec2 anchor;
ivec2 targetOrigin;
ivec2 targetSize;
}source;
#endif
#ifdef IPR_VERTEX
#ifdef IPR_BLUR_SOURCE
void main(){
gl_Position = iprPosition(vec4(stripCorner(gl_VertexID)* 2.0 - 1.0,0.0,1.0));
}
#else
layout(location = 0)in vec2 inPosition;
layout(location = 1)in vec2 inTexcoord;
layout(location = 2)in vec2 inSourceTexcoord;
out vec2 vTexcoord0;
out vec2 vTexcoord1;
void main(){
vec4 p = vertexUniforms.projection;
gl_Position = iprPosition(vec4(p.x * inPosition.x + p.z,p.y * inPosition.y + p.w,0.0,1.0));
vTexcoord0 = vertexUniforms.textureScale * inTexcoord;
vTexcoord1 = vertexUniforms.sourceTextureScale * inSourceTexcoord;
}
#endif
#endif
#ifdef IPR_FRAGMENT
uniform sampler2D texture0;
uniform sampler2D texture1;
layout(location = 0)out vec4 fragColor;
#ifdef IPR_BLUR_SOURCE
void main(){
ivec2 p = ivec2(floor(gl_FragCoord.xy));
if(any(greaterThanEqual(p,source.targetSize))){
fragColor = vec4(0.0);
return;
}
BlurInputRegion region = source.inputRegion;
vec2 local =(vec2(p + source.targetOrigin - source.anchor)+ 0.5 - region.frameMin)/(region.frameMax - region.frameMin);
if(any(lessThan(local,vec2(0.0)))|| any(greaterThanEqual(local,vec2(1.0)))){
fragColor = vec4(0.0);
return;
}
vec2 size = vec2(textureSize(texture0,0));
vec2 uv = clampUVToSampleRect(mix(region.atlasRect.xy,region.atlasRect.zw,local),region.sampleRect,size);
fragColor = textureLod(texture0,uv,0.0);
}
#else
in vec2 vTexcoord0;
in vec2 vTexcoord1;
vec2 blurOffset(int index){
vec4 pair = u.offsetPairs[index / 2];
return((index & 1)== 0)? pair.xy:pair.zw;
}
vec4 blurSample(vec2 texcoord){
return textureLod(texture0,texcoord,0.0);
}
vec4 blurSampleClamped(vec2 texcoord,vec2 minUV){
vec4 color = textureLod(texture0,max(texcoord,minUV),0.0);
if((u.hasCenter & 2)!= 0){
vec2 size = vec2(textureSize(texture0,0));
vec2 p = texcoord * size;
vec2 fade = clamp(p + 0.5,vec2(0.0),vec2(1.0))* clamp(size + 0.5 - p,vec2(0.0),vec2(1.0));
color *= fade.x * fade.y;
}
return color;
}
float kernelWeight(int index){
return u.weight[index / 4][index % 4];
}
vec4 finishBlurColor(vec4 accum,bool allowsNormalization){
if(allowsNormalization && u.divide != 0.0){
accum /= max(0.001,accum.a);
}
return vec4(accum.rgb * u.edrScale,accum.a);
}
vec4 evaluateSeparableGaussian(vec2 center,vec2 minUV,int pairCount,bool includeCenter){
vec4 accum = vec4(0.0);
int weightIndex = 0;
if(includeCenter){
accum = blurSampleClamped(center,minUV)* kernelWeight(0);
weightIndex = 1;
}
for(int pair = 0;pair < pairCount;++pair){
vec2 delta = blurOffset(pair);
vec4 symmetricSum = blurSampleClamped(center - delta,minUV)+ blurSampleClamped(center + delta,minUV);
accum = fma(vec4(kernelWeight(weightIndex + pair)),symmetricSum,accum);
}
return accum;
}
vec4 blurSampleFragment(){
return blurSampleClamped(vTexcoord0,vTexcoord1);
}
vec4 blurClearEdgeFragment(){
return vec4(0.0);
}
vec4 singlePassBlurFragment(){
vec4 sum = vec4(0.0);
for(int index = 0;index < 4;++index){
sum += blurSampleClamped(vTexcoord0 + blurOffset(index),vTexcoord1);
}
return finishBlurColor(sum * u.weight[0].x,true);
}
vec4 blurDownsample4Fragment(){
vec4 accum = vec4(0.0);
for(int index = 0;index < 4;++index){
accum = fma(blurSampleClamped(vTexcoord0 + blurOffset(index),vTexcoord1),vec4(kernelWeight(index)),accum);
}
return finishBlurColor(accum,false);
}
vec4 blurDownsample8Fragment(){
vec2 quadrantSigns[4]= vec2[4](vec2(1.0,1.0),vec2(1.0,-1.0),vec2(-1.0,1.0),vec2(-1.0,-1.0));
vec4 accum = vec4(0.0);
for(int quadrant = 0;quadrant < 4;++quadrant){
for(int index = 0;index < 4;++index){
vec2 delta = quadrantSigns[quadrant]* blurOffset(index);
accum = fma(blurSampleClamped(vTexcoord0 + delta,vTexcoord1),vec4(0.0625),accum);
}
}
return finishBlurColor(accum,false);
}
vec4 blurSeparableFragment(){
int pairs = clamp(u.pairCount,0,7);
bool includeCenter =(u.hasCenter & 1)!= 0;
return finishBlurColor(
evaluateSeparableGaussian(vTexcoord0,vTexcoord1,pairs,includeCenter),
!includeCenter
);
}
vec4 blurUnpremultipliedUpsampleFragment(){
vec4 sampleColor = blurSample(vTexcoord0);
return vec4(sampleColor.rgb / max(sampleColor.a,1e-6),1.0);
}
vec4 blurShadowUpsampleFragment(){
return u.color * blurSample(vTexcoord0).a;
}
vec4 blurKeptSourceUpsampleFragment(){
float kept = textureLod(texture1,vTexcoord1,0.0).a;
return u.color * blurSample(vTexcoord0).a *(1.0 - kept);
}
vec4 blurFieldResolveFragment(){
vec4 sampleColor = blurSample(vTexcoord0);
if(sampleColor.a < 0.5){
discard;
}
vec2 normal = normalize(vec2(sampleColor.g,sampleColor.b));
return vec4(sampleColor.r / sampleColor.a,normal.x,normal.y,1.0);
}
void main(){
fragColor = IPR_BLUR_ENTRY();
}
#endif
#endif
)IPR_WGSL";

const char *const kBackdropCopyShader = R"IPR_WGSL(layout(std140)uniform BackdropCopyUniforms{
vec2 targetSize;
vec2 sourceSize;
vec4 offsets[4];
vec4 weights;
}u;
#ifdef IPR_VERTEX
layout(location = 0)in vec2 inPosition;
layout(location = 1)in vec2 inTexcoord;
out vec2 vTexcoord;
void main(){
vec2 clip = inPosition / u.targetSize * 2.0 - 1.0;
gl_Position = iprPosition(vec4(clip.x,-clip.y,0.0,1.0));
vTexcoord = inTexcoord / u.sourceSize;
}
#endif
#ifdef IPR_FRAGMENT
uniform sampler2D source;
in vec2 vTexcoord;
layout(location = 0)out vec4 fragColor;
void main(){
#if IPR_BACKDROP_DOWNSAMPLE_MODE == 0
fragColor = textureLod(source,vTexcoord,0.0);
#elif IPR_BACKDROP_DOWNSAMPLE_MODE == 1
vec2 texel = 1.0 / u.sourceSize;
vec4 sum = vec4(0.0);
for(int index = 0;index < 4;index++){
sum = fma(textureLod(source,vTexcoord + u.offsets[index].xy * texel,0.0),vec4(u.weights[index]),sum);
}
fragColor = sum;
#else
vec2 texel = 1.0 / u.sourceSize;
vec2 signs[4]= vec2[4](vec2(1.0,1.0),vec2(1.0,-1.0),vec2(-1.0,1.0),vec2(-1.0,-1.0));
vec4 sum = vec4(0.0);
for(int sign = 0;sign < 4;sign++){
for(int index = 0;index < 4;index++){
vec2 offset = u.offsets[index].xy * signs[sign];
sum = fma(textureLod(source,vTexcoord + offset * texel,0.0),vec4(1.0 / 16.0),sum);
}
}
fragColor = sum;
#endif
}
#endif
)IPR_WGSL";

const char *const kBackdropLumaShader = R"IPR_WGSL(layout(std140)uniform BackdropLumaUniforms{
ivec2 origin;
ivec2 bounds;
}u;
#ifdef IPR_VERTEX
void main(){
gl_Position = iprPosition(vec4(stripCorner(gl_VertexID)* 2.0 - 1.0,0.0,1.0));
}
#endif
#ifdef IPR_FRAGMENT
uniform sampler2D source;
layout(location = 0)out vec4 fragColor;
void main(){
ivec2 base = u.origin + ivec2(gl_FragCoord.xy)* 8;
vec4 sum = vec4(0.0);
for(int y = 0;y < 8;y++){
for(int x = 0;x < 8;x++){
ivec2 position = base + ivec2(x,y);
if(all(lessThan(position,u.bounds))){
sum += texelFetch(source,position,0);
}
}
}
fragColor = sum;
}
#endif
)IPR_WGSL";

const char *const kVariableBlurShader = R"IPR_WGSL(struct InputRegion{
vec4 atlasRect;
vec4 sampleRect;
vec2 frameMin;
vec2 frameMax;
};
#ifdef IPR_VERTEX
void main(){
gl_Position = iprPosition(vec4(stripCorner(gl_VertexID)* 2.0 - 1.0,0.0,1.0));
}
#endif
#ifdef IPR_FRAGMENT
layout(location = 0)out vec4 fragColor;
vec2 inputLocal(InputRegion region,vec2 position){
return(position - region.frameMin)/(region.frameMax - region.frameMin);
}
vec2 inputUV(InputRegion region,vec2 local,vec2 texSize){
return clampUVToSampleRect(mix(region.atlasRect.xy,region.atlasRect.zw,local),region.sampleRect,texSize);
}
vec4 combineBinomial3x3(vec4 center,vec4 cardinalSum,vec4 diagonalSum){
return center * 0.25 + cardinalSum * 0.125 + diagonalSum * 0.0625;
}
#if defined(IPR_VB_COPY)
uniform sampler2D chainInput;
layout(std140)uniform CopyUniforms{
InputRegion inputRegion;
vec2 origin;
uint width;
uint height;
}copyUniforms;
void main(){
uvec2 gid = uvec2(gl_FragCoord.xy);
if(gid.x >= copyUniforms.width || gid.y >= copyUniforms.height){
fragColor = vec4(0.0);
return;
}
vec2 pixel = vec2(gid)+ 0.5 - copyUniforms.origin;
vec2 local = inputLocal(copyUniforms.inputRegion,pixel);
vec4 value = vec4(0.0);
if(all(greaterThanEqual(local,vec2(0.0)))&& all(lessThan(local,vec2(1.0)))){
vec2 size = vec2(textureSize(chainInput,0));
value = textureLod(chainInput,inputUV(copyUniforms.inputRegion,local,size),0.0);
}
fragColor = value;
}
#elif defined(IPR_VB_MIRROR_COPY)
uniform sampler2D chainInput;
layout(std140)uniform MirrorCopyUniforms{
InputRegion inputRegion;
vec2 origin;
vec2 clampMin;
vec2 clampMax;
uint width;
uint height;
int skipsBaseLevel;
}mirrorUniforms;
vec4 sampleMirroredTexel(vec2 index,vec2 size){
vec2 pixel = index - mirrorUniforms.origin;
pixel = mix(pixel,2.0 * mirrorUniforms.clampMin - pixel,lessThan(pixel,mirrorUniforms.clampMin));
pixel = mix(pixel,2.0 * mirrorUniforms.clampMax - pixel,greaterThan(pixel,mirrorUniforms.clampMax));
pixel = clamp(pixel,mirrorUniforms.clampMin,mirrorUniforms.clampMax);
vec2 local = inputLocal(mirrorUniforms.inputRegion,pixel + 0.5);
return textureLod(chainInput,inputUV(mirrorUniforms.inputRegion,local,size),0.0);
}
vec4 sampleMirroredBox2x2(vec2 index,vec2 size,bool unitTexelStep){
vec2 p0 = index - mirrorUniforms.origin;
if(unitTexelStep &&
all(greaterThanEqual(p0,mirrorUniforms.clampMin))&&
all(lessThanEqual(p0 + vec2(1.0),mirrorUniforms.clampMax))){
vec2 local = inputLocal(mirrorUniforms.inputRegion,p0 + vec2(1.0));
return textureLod(chainInput,inputUV(mirrorUniforms.inputRegion,local,size),0.0);
}
return 0.25 *(
sampleMirroredTexel(index,size)+
sampleMirroredTexel(index + vec2(1.0,0.0),size)+
sampleMirroredTexel(index + vec2(0.0,1.0),size)+
sampleMirroredTexel(index + vec2(1.0,1.0),size)
);
}
void main(){
uvec2 gid = uvec2(gl_FragCoord.xy);
if(gid.x >= mirrorUniforms.width || gid.y >= mirrorUniforms.height){
fragColor = vec4(0.0);
return;
}
vec2 size = vec2(textureSize(chainInput,0));
if(mirrorUniforms.skipsBaseLevel == 0){
fragColor = sampleMirroredTexel(vec2(gid),size);
return;
}
vec2 frameExtent = mirrorUniforms.inputRegion.frameMax - mirrorUniforms.inputRegion.frameMin;
vec2 texelExtent =(mirrorUniforms.inputRegion.atlasRect.zw - mirrorUniforms.inputRegion.atlasRect.xy)* size;
vec2 texelOrigin = mirrorUniforms.inputRegion.atlasRect.xy * size - mirrorUniforms.inputRegion.frameMin - mirrorUniforms.origin;
bool unitTexelStep = all(lessThan(abs(texelExtent - frameExtent),vec2(1e-3)))&&
all(lessThan(abs(texelOrigin - round(texelOrigin)),vec2(1e-3)));
vec2 base = 2.0 * vec2(gid);
vec4 center = sampleMirroredBox2x2(base,size,unitTexelStep);
vec4 cardinalSum = sampleMirroredBox2x2(base + vec2(-2.0,0.0),size,unitTexelStep)+
sampleMirroredBox2x2(base + vec2(2.0,0.0),size,unitTexelStep)+
sampleMirroredBox2x2(base + vec2(0.0,-2.0),size,unitTexelStep)+
sampleMirroredBox2x2(base + vec2(0.0,2.0),size,unitTexelStep);
vec4 diagonalSum = sampleMirroredBox2x2(base + vec2(-2.0,-2.0),size,unitTexelStep)+
sampleMirroredBox2x2(base + vec2(-2.0,2.0),size,unitTexelStep)+
sampleMirroredBox2x2(base + vec2(2.0,-2.0),size,unitTexelStep)+
sampleMirroredBox2x2(base + vec2(2.0,2.0),size,unitTexelStep);
fragColor = combineBinomial3x3(center,cardinalSum,diagonalSum);
}
#elif defined(IPR_VB_DOWNSAMPLE)
uniform sampler2D chainInput;
layout(std140)uniform DownsampleUniforms{
vec2 texel;
uint width;
uint height;
}downsampleUniforms;
void main(){
uvec2 gid = uvec2(gl_FragCoord.xy);
if(gid.x >= downsampleUniforms.width || gid.y >= downsampleUniforms.height){
fragColor = vec4(0.0);
return;
}
vec2 centerUV =(vec2(gid)+ 0.5)* downsampleUniforms.texel;
vec2 stepX = vec2(downsampleUniforms.texel.x,0.0);
vec2 stepY = vec2(0.0,downsampleUniforms.texel.y);
vec4 center = textureLod(chainInput,centerUV,0.0);
vec4 cardinalSum = textureLod(chainInput,centerUV - stepX,0.0)+
textureLod(chainInput,centerUV + stepX,0.0)+
textureLod(chainInput,centerUV - stepY,0.0)+
textureLod(chainInput,centerUV + stepY,0.0);
vec4 diagonalSum = textureLod(chainInput,centerUV - stepX - stepY,0.0)+
textureLod(chainInput,centerUV - stepX + stepY,0.0)+
textureLod(chainInput,centerUV + stepX - stepY,0.0)+
textureLod(chainInput,centerUV + stepX + stepY,0.0);
fragColor = combineBinomial3x3(center,cardinalSum,diagonalSum);
}
#else
uniform sampler2D chain;
uniform sampler2D mask;
uniform sampler2D fillMask;
layout(std140)uniform VariableBlurUniforms{
vec4 maskAtlasRect;
vec4 maskSampleRect;
vec2 maskFrameMin;
vec2 maskFrameMax;
vec4 fillMaskAtlasRect;
vec4 fillMaskSampleRect;
vec2 fillMaskFrameMin;
vec2 fillMaskFrameMax;
vec2 inputFrameMin;
vec2 inputFrameMax;
vec2 chainOrigin;
vec2 chainSize;
vec2 tap;
vec2 drawableSize;
float maxBlur;
float fillRadius;
float darkenOpacity;
float lightenOpacity;
float normalOpacity;
int hasMask;
int hasFillMask;
int drawsFill;
int normalizesEdges;
int fade;
}u;
float evaluateMaskCoverage(
sampler2D coverageTex,
vec2 pixel,
vec4 atlasRect,
vec4 sampleRect,
vec2 frameMin,
vec2 frameMax,
bool enabled
){
if(!enabled){
return 1.0;
}
if(any(lessThanEqual(frameMax,frameMin))){
return 0.0;
}
vec2 local =(pixel - frameMin)/(frameMax - frameMin);
if(any(lessThan(local,vec2(0.0)))|| any(greaterThanEqual(local,vec2(1.0)))){
return 0.0;
}
vec2 size = vec2(textureSize(coverageTex,0));
vec2 uv = mix(atlasRect.xy,atlasRect.zw,local);
return saturate(textureLod(coverageTex,clampUVToSampleRect(uv,sampleRect,size),0.0).a);
}
float blurSigmaToLod(float sigma){
if(sigma <= 0.0){
return 0.0;
}
return 0.5 * log2(1.0 +(12.0 / 11.0)* sigma * sigma);
}
void main(){
vec2 pixel = gl_FragCoord.xy;
if(any(lessThan(pixel,u.inputFrameMin))|| any(greaterThanEqual(pixel,u.inputFrameMax))){
fragColor = vec4(0.0);
return;
}
float amount = evaluateMaskCoverage(
mask,
pixel,
u.maskAtlasRect,
u.maskSampleRect,
u.maskFrameMin,
u.maskFrameMax,
u.hasMask != 0
);
float sigma = u.maxBlur * amount;
float lod = blurSigmaToLod(sigma);
vec2 uv =(pixel + u.chainOrigin)/ u.chainSize;
vec4 blur = textureLod(chain,uv,lod);
if(u.normalizesEdges != 0){
blur = vec4(blur.rgb / max(0.001,blur.a),1.0);
}
if(u.drawsFill != 0){
float fillLod = blurSigmaToLod(u.fillRadius);
vec4 fillSample = textureLod(chain,uv,fillLod);
vec3 fillColor = fillSample.rgb / max(fillSample.a,1e-6);
vec3 baseColor = blur.rgb / max(blur.a,1e-6);
float fillWeight = evaluateMaskCoverage(
fillMask,
pixel,
u.fillMaskAtlasRect,
u.fillMaskSampleRect,
u.fillMaskFrameMin,
u.fillMaskFrameMax,
u.hasFillMask != 0
);
float darken = fillWeight * u.darkenOpacity;
float lighten = fillWeight * u.lightenOpacity;
vec3 blended = darken * min(baseColor,fillColor)+
lighten * max(baseColor,fillColor)+
(1.0 - darken - lighten)* baseColor;
blended = mix(blended,fillColor,fillWeight * u.normalOpacity);
blur = vec4(blended * blur.a,blur.a);
}
if(u.fade != 0){
blur *= smoothstep(0.0,0.25,sigma);
}
fragColor = blur;
}
#endif
#endif
)IPR_WGSL";

const char *const kGlassShader = R"IPR_WGSL(#ifndef IPR_GLASS_KIND
#define IPR_GLASS_KIND 0
#endif
#ifdef IPR_VERTEX
void main(){
gl_Position = iprPosition(vec4(stripCorner(gl_VertexID)* 2.0 - 1.0,0.0,1.0));
}
#endif
#ifdef IPR_FRAGMENT
uniform sampler2D source;
uniform sampler2D shape;
#if IPR_GLASS_KIND == 0 || IPR_GLASS_KIND == 1
layout(std140)uniform GlassBackgroundParams{
vec4 uvMatrix;
vec4 refraction;
vec4 outerAndBlur;
vec4 blurDistances;
vec4 blurWidths;
vec4 blurFill;
vec4 faceMatrix0;
vec4 faceMatrix1;
vec4 faceMatrix2;
vec4 faceAndClamp;
vec4 bleedMatrix0;
vec4 bleedMatrix1;
vec4 bleedMatrix2;
vec4 bleedParams;
vec4 bleedBand;
vec4 dispersion;
vec4 directions;
vec4 rimGeometry;
vec4 rimStyle;
vec4 ringGeometry;
vec4 ringStyle;
vec4 shadowGeometry;
vec4 shadowBackdrop;
vec4 shadowMatrix0;
vec4 shadowMatrix1;
vec4 shadowMatrix2;
vec4 shadowBlend;
vec4 toneHold;
uvec4 flags;
}params;
layout(std140)uniform GlassDrawUniforms{
SDFFieldInput field;
vec4 sourceMap;
vec4 sourceTextureMap;
vec4 sourceClamp;
vec4 shapeMap;
vec4 shapeClamp;
vec4 quad;
vec2 partHalfExtent;
vec2 partInner;
vec4 outerRect;
int perCorner;
int nineParts;
int drawsCenter;
int outerParts;
float edrScale;
}glassDraw;
#else
layout(std140)uniform GlassDrawUniforms{
SDFFieldInput field;
vec4 sourceMap;
vec4 sourceTextureMap;
vec4 sourceClamp;
vec4 shapeMap;
vec4 shapeClamp;
vec4 quad;
vec2 partHalfExtent;
vec2 partInner;
vec4 outerRect;
int perCorner;
int nineParts;
int drawsCenter;
int outerParts;
float edrScale;
}glassDraw;
layout(std140)uniform GlassForegroundParams{
vec4 uvMatrix;
vec4 refraction;
vec4 dispersion;
vec4 directions;
vec4 edgeFade;
}fgParams;
#endif
layout(location = 0)out vec4 fragColor;
const float kEps = 1e-6;
const float kWidthFloor = 1e-4;
vec2 rotate2D(vec2 v,vec2 cs){
return vec2(cs.x * v.x - cs.y * v.y,cs.y * v.x + cs.x * v.y);
}
vec2 projectNormalToUV(vec2 normal,vec4 uvMatrix){
return vec2(dot(uvMatrix.xy,normal),dot(uvMatrix.zw,normal));
}
vec2 dispersionAxisUV(vec2 normal,vec2 dirCS,vec4 uvMatrix){
vec2 tangent = vec2(-normal.y,normal.x);
return projectNormalToUV(tangent * dirCS.x + normal * dirCS.y,uvMatrix);
}
float bevelDisplacement(float depth,float offset,float amount,float height){
if(amount == 0.0){
return 0.0;
}
float effectiveDepth = depth - offset;
if(height <= 0.0){
return effectiveDepth <= 0.0 ? amount:0.0;
}
float u = saturate(effectiveDepth / height);
return amount *(1.0 - sqrt(max(0.0,u *(2.0 - u))));
}
vec4 glassElement(vec2 p,bool useBox,bool perCorner){
SDFFieldInput field = glassDraw.field;
return sdfElementTexel(
p,
field.halfSize,
field.radii,
field.blend,
perCorner && !useBox,
field.ovalization,
field.gradientMatrix,
useBox
);
}
struct GlassPartRegion{
bool visible;
bool insideElement;
bool useBox;
bool perCorner;
};
GlassPartRegion glassPartRegion(vec2 p){
vec2 a = abs(p);
bool perCorner = glassDraw.perCorner != 0;
if(any(greaterThan(a,glassDraw.partHalfExtent))){
bool inOuter = glassDraw.outerParts != 0 &&
all(greaterThanEqual(p,glassDraw.outerRect.xy))&&
all(lessThanEqual(p,glassDraw.outerRect.zw));
return GlassPartRegion(inOuter,false,false,perCorner);
}
if(glassDraw.nineParts == 0){
return GlassPartRegion(true,true,false,perCorner);
}
bool cornerX = a.x >= glassDraw.partInner.x;
bool cornerY = a.y >= glassDraw.partInner.y;
if(cornerX && cornerY){
return GlassPartRegion(true,true,false,perCorner);
}
if(!cornerX && !cornerY && glassDraw.drawsCenter == 0){
return GlassPartRegion(false,true,true,perCorner);
}
return GlassPartRegion(true,true,true,perCorner);
}
vec2 glassSourcePoint(vec2 position){
return position * glassDraw.sourceMap.xy + glassDraw.sourceMap.zw;
}
bool glassInsideQuad(vec2 position){
return all(greaterThanEqual(position,glassDraw.quad.xy))&& all(lessThan(position,glassDraw.quad.zw));
}
vec2 glassSDFPoint(vec2 position){
SDFFieldInput field = glassDraw.field;
return vec2(dot(field.elementMatrix.xz,position),dot(field.elementMatrix.yw,position))+ field.elementOffset;
}
#if IPR_GLASS_KIND == 0 || IPR_GLASS_KIND == 1
const uint kGlassFlagRefraction = 1u << 0u;
const uint kGlassFlagBlurFill = 1u << 1u;
const uint kGlassFlagBleed = 1u << 2u;
const uint kGlassFlagRimHighlight = 1u << 3u;
const uint kGlassFlagRingShadow = 1u << 4u;
const uint kGlassFlagDropShadow = 1u << 5u;
const uint kGlassFlagDispersion = 1u << 6u;
const uint kGlassFlagSkipsBaseLevel = 1u << 7u;
const vec3 kRec709Luma = vec3(0.2126,0.7152,0.0722);
struct GlassSurface{
vec2 sourceUV;
vec2 shadowField;
vec2 ringField;
float distance;
float aaWidth;
vec2 normal;
float coverage;
float shapeWeight;
vec2 uvAxis;
vec4 sourceClamp;
float edrScale;
};
float hermiteRamp(float x,float edge0,float edge1){
float span = edge1 - edge0;
if(abs(span)< kEps){
return x >= edge0 ? 1.0:0.0;
}
float t = saturate((x - edge0)/ span);
return t * t *(3.0 - 2.0 * t);
}
float blurSigmaToLod(float sigma,bool skipsBaseLevel){
if(sigma <= 0.0){
return 0.0;
}
float baseOffset = skipsBaseLevel ? 0.25:1.0;
return 0.5 * log2(max(1.0,baseOffset +(12.0 / 11.0)* sigma * sigma));
}
float evaluateLayeredBlurSigma(float d,vec4 dists,vec4 widths,float baseSigma){
float w = widths.x;
if(d > dists.x){
if(d < dists.y){
float span = dists.y - dists.x;
w = span > kEps ? mix(widths.x,widths.y,(d - dists.x)/ span):widths.y;
}else if(d < dists.z){
float span = dists.z - dists.y;
w = span > kEps ? mix(widths.y,widths.z,(d - dists.y)/ span):widths.z;
}else if(d < dists.w){
float span = dists.w - dists.z;
w = span > kEps ? mix(widths.z,widths.w,(d - dists.z)/ span):widths.w;
}else{
w = widths.w;
}
}
return baseSigma * w;
}
vec4 sampleBackdrop(vec2 uv,float lod,vec4 clampRect){
return textureLod(source,clamp(uv,clampRect.xy,clampRect.zw),lod);
}
vec3 unpremultiplySafe(vec4 color){
return color.rgb / max(color.a,kEps);
}
vec3 applyColorMatrix3x4(vec3 rgb,vec4 row0,vec4 row1,vec4 row2){
return vec3(dot(rgb,row0.xyz),dot(rgb,row1.xyz),dot(rgb,row2.xyz))+ vec3(row0.w,row1.w,row2.w);
}
vec3 applyLuminanceCeiling(vec3 rgb,float maxLuma){
if(maxLuma >= 0.9999){
return rgb;
}
float luma = max(dot(rgb,kRec709Luma),0.0);
float scale = maxLuma / max(maxLuma +(1.0 - maxLuma)* luma,kEps);
return rgb * scale;
}
vec3 applyFaceTransfer(vec3 rgb){
vec3 rolled = applyLuminanceCeiling(rgb,params.faceAndClamp.y);
return applyColorMatrix3x4(rolled,params.faceMatrix0,params.faceMatrix1,params.faceMatrix2);
}
vec4 sampleSpectralDispersion(vec2 center,vec2 offset,float lod,vec4 clampRect){
if(dot(offset,offset)< 1e-12){
return sampleBackdrop(center,lod,clampRect);
}
float taps[5]= float[5](-1.0,-0.5,0.0,0.5,1.0);
vec3 weights[5]= vec3[5](
vec3(0.00,0.00,0.65),
vec3(0.00,0.25,0.35),
vec3(0.00,0.50,0.00),
vec3(0.35,0.25,0.00),
vec3(0.65,0.00,0.00)
);
vec3 accumRGB = vec3(0.0);
float accumAlpha = 0.0;
for(int i = 0;i < 5;++i){
vec4 s = sampleBackdrop(center + taps[i]* offset,lod,clampRect);
accumRGB += unpremultiplySafe(s)* weights[i];
accumAlpha += s.a;
}
float meanAlpha = accumAlpha * 0.2;
return vec4(accumRGB * meanAlpha,meanAlpha);
}
float evaluateRimHighlight(GlassSurface surface){
float height = params.rimGeometry.x;
float amount = params.rimGeometry.w;
if(height <= 0.0 || amount <= 0.0 || surface.shapeWeight <= 0.0){
return 0.0;
}
float offset = params.rimGeometry.y;
float shifted = offset + surface.distance;
float depth = -shifted;
float halfWidth = surface.aaWidth * 0.5;
bool exteriorStroke =(offset < 0.0)&&(abs(height + offset)< 1e-3);
if(shifted >= halfWidth ||(exteriorStroke ?(surface.coverage >= 1.0):(depth >= height + halfWidth))){
return 0.0;
}
float invWidth = 1.0 / surface.aaWidth;
float outerEdge = saturate(depth * invWidth + 0.5);
float innerEdge = 1.0 - surface.coverage;
float radial = 1.0;
if(!exteriorStroke){
innerEdge = saturate((height - depth)* invWidth + 0.5);
float t = 1.0 - saturate(depth / height);
radial = t * t *(3.0 - 2.0 * t);
}
float envelope = radial * surface.shapeWeight * innerEdge * outerEdge;
float cosSpread = params.rimGeometry.z;
float alignment = abs(dot(params.directions.zw,surface.normal));
float lobe = saturate((alignment - cosSpread)/ max(1.0 - cosSpread,kEps));
float angular = pow(lobe,1.0 + amount);
return envelope * angular;
}
float evaluateRingShadow(GlassSurface surface){
float opacity = params.ringStyle.x;
float interiorMask = params.ringStyle.y;
if(opacity <= 0.0 ||(surface.coverage <= 0.0 && interiorMask >= 1.0)){
return 0.0;
}
float invRadius = 1.0 / max(params.ringGeometry.w,kEps);
float r0 = surface.ringField.x * invRadius;
float r1 = r0 + params.ringGeometry.z * invRadius;
float band = saturate(
gaussianShadowFalloff(r0 * kInverseSqrt2)- gaussianShadowFalloff(r1 * kInverseSqrt2)
);
return opacity * surface.ringField.y * band * mix(1.0,surface.coverage,interiorMask);
}
vec4 evaluateDropShadow(GlassSurface surface,bool skipsBaseLevel,out float shadowCoverage){
shadowCoverage = 0.0;
if(surface.coverage >= 1.0 || params.shadowGeometry.w <= 0.0){
return vec4(0.0);
}
float invRadius = 1.0 / max(params.shadowGeometry.z,kEps);
float falloff = gaussianShadowFalloff(surface.shadowField.x * invRadius);
shadowCoverage = falloff * surface.shadowField.y * params.shadowGeometry.w;
float contribution = params.shadowBlend.x;
float fillAlpha = params.shadowBlend.y;
vec4 shadowTint;
if(contribution > kEps){
float shift = bevelDisplacement(
-surface.distance,params.shadowBackdrop.z,params.shadowBackdrop.x,params.shadowBackdrop.y
);
vec2 readUV = surface.sourceUV + shift * surface.uvAxis;
float lod = blurSigmaToLod(params.shadowBackdrop.w,skipsBaseLevel);
vec3 straight = unpremultiplySafe(sampleBackdrop(readUV,lod,surface.sourceClamp));
vec3 matrixRGB = vec3(
dot(straight,params.shadowMatrix0.xyz),
dot(straight,params.shadowMatrix1.xyz),
dot(straight,params.shadowMatrix2.xyz)
)* contribution + vec3(params.shadowMatrix0.w,params.shadowMatrix1.w,params.shadowMatrix2.w);
shadowTint = vec4(matrixRGB,mix(fillAlpha,1.0,contribution));
}else{
shadowTint = vec4(params.shadowMatrix0.w,params.shadowMatrix1.w,params.shadowMatrix2.w,fillAlpha);
}
return shadowTint * shadowCoverage;
}
vec4 evaluateFaceLayer(GlassSurface surface){
if(surface.coverage <= 0.0){
return vec4(0.0);
}
uint f = params.flags.x;
bool hasRefraction =(f & kGlassFlagRefraction)!= 0u;
bool hasBlurFill =(f & kGlassFlagBlurFill)!= 0u;
bool hasBleed =(f & kGlassFlagBleed)!= 0u;
bool hasDispersion =(f & kGlassFlagDispersion)!= 0u;
bool skipsBaseLevel =(f & kGlassFlagSkipsBaseLevel)!= 0u;
float depth = -surface.distance;
float baseSigma = params.outerAndBlur.w;
vec4 primarySample;
if(hasRefraction || hasDispersion){
float innerShift = bevelDisplacement(depth,0.0,params.refraction.x,params.refraction.y);
float sigma = evaluateLayeredBlurSigma(surface.distance + innerShift,params.blurDistances,params.blurWidths,baseSigma);
float lod = blurSigmaToLod(sigma,skipsBaseLevel);
vec2 refractedUV = surface.sourceUV + innerShift * surface.uvAxis;
if(hasDispersion){
float amp = bevelDisplacement(depth,params.dispersion.z,params.dispersion.x,params.dispersion.y);
vec2 dispDir = dispersionAxisUV(surface.normal,params.directions.xy,params.uvMatrix);
primarySample = sampleSpectralDispersion(refractedUV,amp * dispDir,lod,surface.sourceClamp);
}else{
primarySample = sampleBackdrop(refractedUV,lod,surface.sourceClamp);
}
}else{
float lod = blurSigmaToLod(baseSigma * params.blurWidths.x,skipsBaseLevel);
primarySample = sampleBackdrop(surface.sourceUV,lod,surface.sourceClamp);
}
vec4 face = vec4(unpremultiplySafe(primarySample),1.0);
if(hasBlurFill){
float fillLod = blurSigmaToLod(params.blurFill.x,skipsBaseLevel);
vec3 fillRGB = unpremultiplySafe(sampleBackdrop(surface.sourceUV,fillLod,surface.sourceClamp));
float darken = params.blurFill.y;
float lighten = params.blurFill.z;
vec3 blended =
lighten * max(face.rgb,fillRGB)+ darken * min(face.rgb,fillRGB)+(1.0 - darken - lighten)* face.rgb;
face = vec4(mix(blended,fillRGB,params.blurFill.w),1.0);
}
if(hasRefraction && params.outerAndBlur.z > 0.0){
float mixFactor = hermiteRamp(surface.distance,params.outerAndBlur.x,params.outerAndBlur.y);
if(mixFactor > 0.0){
float outerShift = bevelDisplacement(depth,0.0,params.refraction.z,params.refraction.w);
float outerSigma =
evaluateLayeredBlurSigma(surface.distance + outerShift,params.blurDistances,params.blurWidths,baseSigma);
vec2 outerUV = surface.sourceUV + outerShift * surface.uvAxis;
vec4 outerSample =
sampleBackdrop(outerUV,blurSigmaToLod(outerSigma,skipsBaseLevel),surface.sourceClamp);
face = mix(face,vec4(unpremultiplySafe(outerSample),outerSample.a),params.outerAndBlur.z * mixFactor);
}
}
float faceOpacity = params.faceAndClamp.x;
if(faceOpacity > 0.0){
face = vec4(mix(face.rgb,applyFaceTransfer(face.rgb),faceOpacity),face.a);
}
if(hasBleed){
float band = hermiteRamp(surface.distance,params.bleedBand.x,params.bleedBand.y);
if(band > 0.0){
float bleedShift = bevelDisplacement(depth,0.0,params.bleedParams.x,params.bleedParams.y);
vec2 bleedUV = surface.sourceUV + bleedShift * surface.uvAxis;
float bleedLod = blurSigmaToLod(params.bleedParams.z,skipsBaseLevel);
vec3 bleedSrc = unpremultiplySafe(sampleBackdrop(bleedUV,bleedLod,surface.sourceClamp));
vec3 bleedRGB = applyColorMatrix3x4(bleedSrc,params.bleedMatrix0,params.bleedMatrix1,params.bleedMatrix2);
float luma = saturate(dot(face.rgb,kRec709Luma));
float tone = params.bleedBand.z > 0.5 ? luma:(1.0 - luma);
float weight = band *(tone * tone * tone)* params.bleedParams.w;
face = vec4(mix(face.rgb,bleedRGB,weight),face.a);
}
}
return face;
}
vec4 applyRimLighting(vec4 composited,float highlight,GlassSurface surface){
vec3 rgb = composited.rgb;
vec3 backdrop = vec3(0.0);
if(composited.a < 1.0){
backdrop = unpremultiplySafe(sampleBackdrop(surface.sourceUV,0.0,surface.sourceClamp));
vec3 exterior = backdrop;
float faceOpacity = params.faceAndClamp.x;
if(faceOpacity > 0.0){
vec3 transferred = applyFaceTransfer(backdrop);
exterior = mix(backdrop,transferred,faceOpacity * highlight);
}
rgb = exterior *(1.0 - composited.a)+ composited.rgb;
}
float bias = params.rimStyle.x * highlight;
vec3 lit = bias < 0.0 ?(rgb * exp(2.0 * bias)):(vec3(1.0)-(vec3(1.0)- rgb)* exp(-2.0 * bias));
float extension = params.rimStyle.y * highlight;
float litAlpha = composited.a +(1.0 - composited.a)* extension;
return vec4(lit -(1.0 - litAlpha)* backdrop,litAlpha);
}
vec4 applyToneHoldAndClamp(vec4 color,float distance,float edrScale){
if(params.toneHold.x > 0.0){
float holdRamp = 1.0 - hermiteRamp(distance,params.toneHold.y,params.toneHold.z);
float clampedAlpha = saturate(color.a);
vec4 held = vec4(params.toneHold.w * unpremultiplySafe(color)* clampedAlpha,clampedAlpha);
color = mix(color,held,holdRamp * params.toneHold.x);
}
float clampLimit = params.faceAndClamp.z;
if(clampLimit > 0.0){
vec3 straight = unpremultiplySafe(color);
if(params.faceAndClamp.w > 0.5){
float peak = max(max(straight.x,straight.y),straight.z);
if(peak > clampLimit){
straight *= clampLimit / peak;
}
}else{
straight = clamp(straight,vec3(0.0),vec3(clampLimit));
}
color = vec4(straight * color.a,color.a);
}
return vec4(edrScale * color.rgb,color.a);
}
vec4 shadeGlassBackground(GlassSurface surface){
uint f = params.flags.x;
bool hasRim =(f & kGlassFlagRimHighlight)!= 0u;
bool hasRing =(f & kGlassFlagRingShadow)!= 0u;
bool hasShadow =(f & kGlassFlagDropShadow)!= 0u;
bool skipsBaseLevel =(f & kGlassFlagSkipsBaseLevel)!= 0u;
float highlight = hasRim ? evaluateRimHighlight(surface):0.0;
float ring = hasRing ? evaluateRingShadow(surface):0.0;
float shadowCoverage = 0.0;
vec4 shadow = hasShadow ? evaluateDropShadow(surface,skipsBaseLevel,shadowCoverage):vec4(0.0);
if(surface.coverage <= 0.0 && shadowCoverage < kEps && highlight < kEps && ring < kEps){
return vec4(0.0);
}
vec4 face = evaluateFaceLayer(surface);
vec4 composited = mix(shadow,face,surface.coverage);
if(hasRing && ring > 0.0){
composited = composited *(1.0 - ring)+ vec4(0.0,0.0,0.0,ring);
}
if(hasRim && highlight > kEps){
composited = applyRimLighting(composited,highlight,surface);
}
return applyToneHoldAndClamp(composited,surface.distance,surface.edrScale);
}
#if IPR_GLASS_KIND == 0
void main(){
vec2 position = gl_FragCoord.xy;
bool visible = glassInsideQuad(position);
vec2 shapeUV = position * glassDraw.shapeMap.xy + glassDraw.shapeMap.zw;
vec4 shapeClamp = glassDraw.shapeClamp;
vec4 field = texture(shape,clamp(shapeUV,shapeClamp.xy,shapeClamp.zw));
float d = field.x;
float fw = max(fwidth(d),kWidthFloor);
if(!visible){
fragColor = vec4(0.0);
return;
}
float cov = field.w * saturate(-d / fw + 0.5);
vec2 shadowField = vec2(0.0);
if((params.flags.x & kGlassFlagDropShadow)!= 0u && cov < 1.0){
shadowField = texture(shape,clamp(shapeUV + params.shadowGeometry.xy,shapeClamp.xy,shapeClamp.zw)).xw;
}
vec2 ringField = vec2(0.0);
if((params.flags.x & kGlassFlagRingShadow)!= 0u &&(cov > 0.0 || params.ringStyle.y < 1.0)){
ringField = texture(shape,clamp(shapeUV + params.ringGeometry.xy,shapeClamp.xy,shapeClamp.zw)).xw;
}
vec2 normal = field.yz;
GlassSurface surface = GlassSurface(
glassSourcePoint(position),
shadowField,
ringField,
d,
fw,
normal,
cov,
field.w,
projectNormalToUV(normal,params.uvMatrix),
glassDraw.sourceClamp,
glassDraw.edrScale
);
fragColor = shadeGlassBackground(surface);
}
#else
void main(){
vec2 position = gl_FragCoord.xy;
vec2 sdfPoint = glassSDFPoint(position);
vec2 sourceUV = glassSourcePoint(position);
GlassPartRegion part = glassPartRegion(sdfPoint);
vec4 element = glassElement(sdfPoint,part.useBox,part.perCorner);
float rawWidth = max(fwidth(element.x),kWidthFloor);
if(!part.visible){
fragColor = vec4(0.0);
return;
}
bool insideElement = part.insideElement;
float d = insideElement ? element.x:0.0;
vec2 normal = insideElement ? element.yz:vec2(0.0);
float fw = insideElement ? rawWidth:kWidthFloor;
float cov = insideElement ?(element.w * saturate(-d / fw + 0.5)):0.0;
vec2 shadowField = vec2(0.0);
if((params.flags.x & kGlassFlagDropShadow)!= 0u && cov < 1.0){
shadowField = glassElement(sdfPoint + params.shadowGeometry.xy,false,part.perCorner).xw;
}
vec2 ringField = vec2(0.0);
if((params.flags.x & kGlassFlagRingShadow)!= 0u &&(cov > 0.0 || params.ringStyle.y < 1.0)){
ringField = glassElement(sdfPoint + params.ringGeometry.xy,false,part.perCorner).xw;
}
GlassSurface surface = GlassSurface(
sourceUV,
shadowField,
ringField,
d,
fw,
normal,
cov,
insideElement ? 1.0:0.0,
projectNormalToUV(normal,params.uvMatrix),
glassDraw.sourceClamp,
glassDraw.edrScale
);
fragColor = shadeGlassBackground(surface);
}
#endif
#else
vec4 sampleForegroundSource(vec2 position){
vec2 uv = position * glassDraw.sourceTextureMap.xy + glassDraw.sourceTextureMap.zw;
return texture(source,clamp(uv,glassDraw.sourceClamp.xy,glassDraw.sourceClamp.zw));
}
vec4 sampleForegroundDispersion(vec2 center,vec2 offset){
if(dot(offset,offset)< 1e-12){
vec4 s = sampleForegroundSource(center);
return vec4(s.rgb / max(s.a,kEps),s.a);
}
float taps[5]= float[5](-1.0,-0.5,0.0,0.5,1.0);
vec3 weights[5]= vec3[5](
vec3(0.00,0.00,0.65),
vec3(0.00,0.25,0.35),
vec3(0.00,0.50,0.00),
vec3(0.35,0.25,0.00),
vec3(0.65,0.00,0.00)
);
vec3 accumRGB = vec3(0.0);
float accumAlpha = 0.0;
for(int i = 0;i < 5;++i){
vec4 s = sampleForegroundSource(center + taps[i]* offset);
accumRGB +=(s.rgb / max(s.a,kEps))* weights[i];
accumAlpha += s.a;
}
return vec4(accumRGB,accumAlpha * 0.2);
}
vec4 shadeGlassForeground(vec2 sourcePoint,vec4 shapeField,bool visible,float edrScale){
float d = shapeField.x;
float derivativeWidth = fwidth(d);
if(!visible || shapeField.w < 0.001){
return vec4(0.0);
}
float coverage = saturate(0.5 - d / max(derivativeWidth,1e-4))* shapeField.w;
float depth = -d;
vec2 normal = shapeField.yz;
vec2 refractionAxis = projectNormalToUV(rotate2D(normal,fgParams.directions.xy),fgParams.uvMatrix);
float refractionMagnitude = bevelDisplacement(
depth,fgParams.refraction.z,fgParams.refraction.x,fgParams.refraction.y
);
vec2 refractedCenter = sourcePoint + refractionMagnitude * refractionAxis;
vec2 dispersionAxis = dispersionAxisUV(normal,fgParams.directions.zw,fgParams.uvMatrix);
float dispersionMagnitude = bevelDisplacement(
depth,fgParams.dispersion.z,fgParams.dispersion.x,fgParams.dispersion.y
);
vec2 dispersionOffset = dispersionMagnitude * dispersionAxis;
vec4 dispersed = sampleForegroundDispersion(refractedCenter,dispersionOffset);
float alpha = coverage * dispersed.a;
vec4 premultiplied = vec4(dispersed.rgb *(alpha * edrScale),alpha);
float edgeSpan = fgParams.edgeFade.y - fgParams.edgeFade.x;
float edgeRamp = abs(edgeSpan)> kEps
? saturate((d - fgParams.edgeFade.x)/ edgeSpan)
:(d >= fgParams.edgeFade.x ? 1.0:0.0);
float edgeMaskOpacity = mix(fgParams.edgeFade.z,fgParams.edgeFade.w,edgeRamp);
return(1.0 - edgeMaskOpacity)* premultiplied;
}
#if IPR_GLASS_KIND == 2
void main(){
vec2 position = gl_FragCoord.xy;
vec2 shapeUV = position * glassDraw.shapeMap.xy + glassDraw.shapeMap.zw;
vec4 field = texture(shape,clamp(shapeUV,glassDraw.shapeClamp.xy,glassDraw.shapeClamp.zw));
fragColor = shadeGlassForeground(glassSourcePoint(position),field,glassInsideQuad(position),glassDraw.edrScale);
}
#else
void main(){
vec2 position = gl_FragCoord.xy;
vec2 sdfPoint = glassSDFPoint(position);
GlassPartRegion part = glassPartRegion(sdfPoint);
vec4 field = glassElement(sdfPoint,part.useBox,part.perCorner);
fragColor = shadeGlassForeground(glassSourcePoint(position),field,part.visible,glassDraw.edrScale);
}
#endif
#endif
#endif
)IPR_WGSL";

const char *const kMipmapShader = R"IPR_WGSL(#ifdef IPR_VERTEX
void main(){
vec2 corner = vec2(float((gl_VertexID << 1)& 2),float(gl_VertexID & 2));
gl_Position = iprPosition(vec4(corner * 2.0 - 1.0,0.0,1.0));
}
#endif
#ifdef IPR_FRAGMENT
uniform sampler2D source;
layout(location = 0)out vec4 fragColor;
void main(){
ivec2 last = textureSize(source,0)- 1;
ivec2 base = ivec2(gl_FragCoord.xy)* 2;
vec4 sum = texelFetch(source,min(base,last),0)+ texelFetch(source,min(base + ivec2(1,0),last),0)+
texelFetch(source,min(base + ivec2(0,1),last),0)+ texelFetch(source,min(base + ivec2(1,1),last),0);
fragColor = sum * 0.25;
}
#endif
)IPR_WGSL";

} // namespace ipr::webgl
