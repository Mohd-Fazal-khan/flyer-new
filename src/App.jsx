
import React, { useState, useRef, useEffect } from 'react';
import { Upload, Info, Loader2 } from 'lucide-react';
import { Cloudinary } from "@cloudinary/url-gen";
import { upscale } from "@cloudinary/url-gen/actions/effect";
import { initializeModel, processImage } from "./process";
import Tesseract from 'tesseract.js';

const ProductDetectionViewer = () => {
  const [image, setImage] = useState(null);
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [hoveredProduct, setHoveredProduct] = useState(null);
  const [groupedDetections, setGroupedDetections] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [croppedImage, setCroppedImage] = useState(null);
  const [upscaledImage, setUpscaledImage] = useState(null);
  const [isUpscaling, setIsUpscaling] = useState(false);
  const [isBgRemovalReady, setIsBgRemovalReady] = useState(false);
  const [isExtractingText, setIsExtractingText] = useState(false);
  const [extractedText, setExtractedText] = useState({
    names: [],
    descriptions: [],
    prices: []
  });
  
  const imgRef = useRef(null);
  const [imgDimensions, setImgDimensions] = useState({ width: 0, height: 0 });

  const ROBOFLOW_API_URL = "https://serverless.roboflow.com/products-2-phhqv/1";
  const ROBOFLOW_API_KEY = "ECVelqlGUuYC3IY8GbPp";

  const cld = new Cloudinary({
    cloud: { cloudName: 'dhsvjvgec' }
  });

  useEffect(() => {
    (async () => {
      try {
        await initializeModel();
        setIsBgRemovalReady(true);
      } catch (err) {
        console.error('Background removal model init failed:', err);
        setError('Failed to load background removal capabilities');
      }
    })();
  }, []);

  const convertToBase64 = (file) => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => {
        const base64 = reader.result.split(',')[1];
        resolve(base64);
      };
      reader.onerror = reject;
    });
  };

  const detectProducts = async (base64Image) => {
    try {
      const response = await fetch(`${ROBOFLOW_API_URL}?api_key=${ROBOFLOW_API_KEY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: base64Image
      });

      if (!response.ok) throw new Error(`API Error: ${response.statusText}`);

      const data = await response.json();
      console.log(data.predictions);
      return data.predictions || [];
      
    } catch (err) {
      throw new Error(`Failed to detect products: ${err.message}`);
    }
  };

  // Updated groupAndSortDetections with bounding box overlap check
  const groupAndSortDetections = (detections) => {
    if (!Array.isArray(detections) || detections.length === 0) return {};

    const centerOf = (d) => ({ x: d.x, y: d.y });
    const dist2 = (a, b) => {
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      return dx * dx + dy * dy;
    };

    // 1) Get product anchors
    const productAnchors = detections.filter(d => d.class === 'product').map(d => ({ ...d }));

    // If no product anchors, fallback to all detections as anchors
    const anchors = productAnchors.length > 0 ? productAnchors : detections.map(d => ({ ...d }));

    // 2) Sort anchors in reading order (top -> left)
    anchors.sort((a, b) => {
      const yDiff = a.y - b.y;
      if (Math.abs(yDiff) < 1) return a.x - b.x;
      return yDiff;
    });

    // 3) Assign position index to anchors
    anchors.forEach((a, idx) => { a.position = idx + 1; });

    // Build anchor bounding boxes for overlap check
    const anchorBoxes = anchors.map(a => ({
      ...a,
      left: a.x - a.width / 2,
      right: a.x + a.width / 2,
      top: a.y - a.height / 2,
      bottom: a.y + a.height / 2
    }));

    // 4) Assign position to detections based on overlap or nearest anchor
    const detectionsWithPosition = detections.map(det => {
      const c = centerOf(det);

      // Check overlap with anchors first
      let assignedAnchor = null;
      for (const anchor of anchorBoxes) {
        const overlapX = (det.x + det.width / 2) > anchor.left && (det.x - det.width / 2) < anchor.right;
        const overlapY = (det.y + det.height / 2) > anchor.top && (det.y - det.height / 2) < anchor.bottom;
        if (overlapX && overlapY) {
          assignedAnchor = anchor;
          break;
        }
      }

      // If no overlap, fallback nearest center
      if (!assignedAnchor) {
        let nearest = anchors[0];
        let best = dist2(c, centerOf(nearest));
        for (let i = 1; i < anchors.length; i++) {
          const a = anchors[i];
          const d2 = dist2(c, centerOf(a));
          if (d2 < best) {
            best = d2;
            nearest = a;
          }
        }
        assignedAnchor = nearest;
      }

      return { ...det, position: assignedAnchor.position };
    });

    // 5) Group by class and sort by position, then y,x
    const groups = {};
    detectionsWithPosition.forEach(det => {
      if (!groups[det.class]) groups[det.class] = [];
      groups[det.class].push(det);
    });

    Object.keys(groups).forEach(cls => {
      groups[cls].sort((a, b) => {
        if (a.position !== b.position) return a.position - b.position;
        if (Math.abs(a.y - b.y) < 1) return a.x - b.x;
        return a.y - b.y;
      });
    });

    return groups;
  };

  // Function to extract text from a detection using OCR
  const extractTextFromDetection = async (detection) => {
    if (!imgRef.current) return '';

    try {
      const croppedImageData = getCroppedImage(detection);
      if (!croppedImageData) return '';

      const result = await Tesseract.recognize(croppedImageData, 'eng', {
        logger: m => console.log(m)
      });

      return result.data.text.trim();
    } catch (error) {
      console.error('OCR Error:', error);
      return '';
    }
  };

  // Function to extract text from all name, description, and price detections
  const extractAllText = async (groupedDetections) => {
    setIsExtractingText(true);
    
    const names = [];
    const descriptions = [];
    const prices = [];

    try {
      // Extract text from name detections
      if (groupedDetections.name) {
        for (const nameDetection of groupedDetections.name) {
          const text = await extractTextFromDetection(nameDetection);
          names.push({
            position: nameDetection.position,
            text: text,
            detection: nameDetection
          });
        }
      }

      // Extract text from description detections
      if (groupedDetections.description) {
        for (const descDetection of groupedDetections.description) {
          const text = await extractTextFromDetection(descDetection);
          descriptions.push({
            position: descDetection.position,
            text: text,
            detection: descDetection
          });
        }
      }

      // Extract text from price detections
      if (groupedDetections.price) {
        for (const priceDetection of groupedDetections.price) {
          const text = await extractTextFromDetection(priceDetection);
          prices.push({
            position: priceDetection.position,
            text: text,
            detection: priceDetection
          });
        }
      }

      setExtractedText({
        names: names.sort((a, b) => a.position - b.position),
        descriptions: descriptions.sort((a, b) => a.position - b.position),
        prices: prices.sort((a, b) => a.position - b.position)
      });

    } catch (error) {
      console.error('Text extraction failed:', error);
      setError('Failed to extract text from some detections');
    } finally {
      setIsExtractingText(false);
    }
  };

  const handleImageUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    setLoading(true);
    setError(null);
    setSelectedProduct(null);
    setGroupedDetections({});
    setCroppedImage(null);
    setUpscaledImage(null);
    setExtractedText({ names: [], descriptions: [], prices: [] });

    try {
      const imageUrl = URL.createObjectURL(file);
      setImage(imageUrl);

      const base64Image = await convertToBase64(file);
      const detections = await detectProducts(base64Image);

      if (detections.length === 0) {
        setError('No products detected in the image');
      } else {
        const groupedSorted = groupAndSortDetections(detections);
        setGroupedDetections(groupedSorted);
        
        // Start text extraction after detections are set
        setTimeout(() => {
          if (imgRef.current) {
            extractAllText(groupedSorted);
          }
        }, 100);
      }
    } catch (err) {
      setError(err.message);
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleImageLoad = () => {
    if (imgRef.current) {
      setImgDimensions({
        width: imgRef.current.offsetWidth,
        height: imgRef.current.offsetHeight
      });
    }
  };

  const getCroppedImage = (detection) => {
    if (!imgRef.current || !detection) return null;

    const img = imgRef.current;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");

    const sx = detection.x - detection.width / 2;
    const sy = detection.y - detection.height / 2;
    const sWidth = detection.width;
    const sHeight = detection.height;

    canvas.width = sWidth;
    canvas.height = sHeight;

    ctx.drawImage(img, sx, sy, sWidth, sHeight, 0, 0, sWidth, sHeight);

    return canvas.toDataURL("image/png");
  };

  const removeBackgroundFromUrl = async (imageUrl) => {
    if (!isBgRemovalReady) throw new Error('Background removal model not ready');

    const response = await fetch(imageUrl);
    const blob = await response.blob();
    const file = new File([blob], 'upscaled.png', { type: 'image/png' });

    const result = await processImage(file);
    if (!result || !result.processedFile) throw new Error('Background removal failed');

    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(result.processedFile);
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Failed to convert processed image to data URL'));
    });
  };

  const uploadAndUpscale = async (croppedImageData) => {
    setIsUpscaling(true);
    try {
      const blob = await fetch(croppedImageData).then(res => res.blob());
      const formData = new FormData();
      formData.append('file', blob);
      formData.append('upload_preset', 'unsigned_preset_demo');

      const uploadResponse = await fetch(
        `https://api.cloudinary.com/v1_1/dhsvjvgec/image/upload`,
        { method: 'POST', body: formData }
      );

      const uploadData = await uploadResponse.json();

      if (uploadData.public_id) {
        const upscaledImg = cld.image(uploadData.public_id);
        upscaledImg.effect(upscale());

        const upscaledUrl = upscaledImg.toURL();

        const bgRemovedUpscaled = await removeBackgroundFromUrl(upscaledUrl);

        setUpscaledImage(bgRemovedUpscaled);
      }
    } catch (err) {
      console.error('Upscaling or background removal failed:', err);
      alert('Failed to upscale or remove background from image');
    } finally {
      setIsUpscaling(false);
    }
  };

  const handleProductClick = async (detection) => {
    setSelectedProduct(detection);
    setUpscaledImage(null);
    setCroppedImage(null);
    setIsUpscaling(true);

    try {
      const cropped = getCroppedImage(detection);
      setCroppedImage(cropped);

      await uploadAndUpscale(cropped);
    } catch (err) {
      console.error('Error in cropping or processing:', err);
      alert('Failed to process cropped image');
      setIsUpscaling(false);
    }
  };

  const getScaledCoords = (detection) => {
    if (!imgRef.current) return null;

    const img = imgRef.current;
    const naturalWidth = img.naturalWidth;
    const naturalHeight = img.naturalHeight;
    const displayWidth = img.offsetWidth;
    const displayHeight = img.offsetHeight;

    const scaleX = displayWidth / naturalWidth;
    const scaleY = displayHeight / naturalHeight;

    return {
      left: (detection.x - detection.width / 2) * scaleX,
      top: (detection.y - detection.height / 2) * scaleY,
      width: detection.width * scaleX,
      height: detection.height * scaleY
    };
  };

  const resetUpload = () => {
    setImage(null);
    setSelectedProduct(null);
    setGroupedDetections({});
    setError(null);
    setCroppedImage(null);
    setUpscaledImage(null);
    setExtractedText({ names: [], descriptions: [], prices: [] });
  };

  const colorMap = {
    product: 'blue-500',
    name: 'green-500',
    description: 'orange-500',
    price: 'black-500',
  };

  // Get extracted text for current selected product
  const getCurrentProductText = () => {
    if (!selectedProduct) return null;
    
    const position = selectedProduct.position;
    return {
      name: extractedText.names.find(n => n.position === position)?.text || 'Not extracted',
      description: extractedText.descriptions.find(d => d.position === position)?.text || 'Not extracted',
      price: extractedText.prices.find(p => p.position === position)?.text || 'Not extracted'
    };
  };

  const currentProductText = getCurrentProductText();

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 to-slate-800 p-6">
      <div className="max-w-7xl mx-auto">
        <div className="bg-white rounded-xl shadow-2xl overflow-hidden">
          {/* Header */}
          <div className="bg-gradient-to-r from-blue-600 to-purple-600 p-6">
            <h1 className="text-3xl font-bold text-white mb-2">Product Detection</h1>
            <p className="text-blue-100">
              Upload your flyer image for AI-powered product detection and upscaling
            </p>
          </div>

          {/* Upload Section */}
          {!image && (
            <div className="p-12">
              <label className="flex flex-col items-center justify-center w-full h-64 border-3 border-dashed border-gray-300 rounded-lg cursor-pointer hover:bg-gray-50 transition-colors">
                <div className="flex flex-col items-center justify-center pt-5 pb-6">
                  {loading ? (
                    <>
                      <Loader2 className="w-16 h-16 text-blue-500 mb-4 animate-spin" />
                      <p className="mb-2 text-xl font-semibold text-gray-700">Detecting products...</p>
                      <p className="text-sm text-gray-500">Please wait while we analyze your image</p>
                    </>
                  ) : (
                    <>
                      <Upload className="w-16 h-16 text-gray-400 mb-4" />
                      <p className="mb-2 text-xl font-semibold text-gray-700">Click to upload flyer image</p>
                      <p className="text-sm text-gray-500">PNG, JPG or JPEG (MAX. 10MB)</p>
                    </>
                  )}
                </div>
                <input
                  type="file"
                  className="hidden"
                  accept="image/*"
                  onChange={handleImageUpload}
                  disabled={loading}
                />
              </label>
              {error && (
                <div className="mt-4 p-4 bg-red-100 border border-red-400 text-red-700 rounded">
                  <p className="font-semibold">Error:</p>
                  <p className="text-sm">{error}</p>
                </div>
              )}
            </div>
          )}

          {/* Loading Overlay */}
          {loading && image && (
            <div className="p-12 text-center">
              <Loader2 className="w-16 h-16 text-blue-500 mx-auto mb-4 animate-spin" />
              <p className="text-xl font-semibold text-gray-700">Analyzing image with Roboflow AI...</p>
            </div>
          )}

          {/* Image Viewer */}
          {image && !loading && Object.keys(groupedDetections).length > 0 && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 p-6">
              {/* Image with bounding boxes */}
              <div className="lg:col-span-2">
                <div className="bg-gray-100 rounded-lg p-4">
                  <div className="relative inline-block">
                    <img
                      ref={imgRef}
                      src={image}
                      alt="Flyer"
                      className="max-w-full h-auto rounded shadow-lg"
                      onLoad={handleImageLoad}
                    />
                    {imgDimensions.width > 0 && Object.entries(groupedDetections).map(([cls, detections]) =>
                      detections.map(detection => {
                        const coords = getScaledCoords(detection);
                        if (!coords) return null;

                        const isSelected = selectedProduct?.detection_id === detection.detection_id;
                        const isHovered = hoveredProduct?.detection_id === detection.detection_id;

                        const baseColor = colorMap[cls] || 'gray-500';

                        return (
                          <div
                            key={detection.detection_id}
                            className={`absolute cursor-pointer transition-all ${isSelected ? 'z-20' : 'z-10'}`}
                            style={{
                              left: `${coords.left}px`,
                              top: `${coords.top}px`,
                              width: `${coords.width}px`,
                              height: `${coords.height}px`
                            }}
                            onClick={() => handleProductClick(detection)}
                            onMouseEnter={() => setHoveredProduct(detection)}
                            onMouseLeave={() => setHoveredProduct(null)}
                          >
                            <div
                              className={`w-full h-full border-3 rounded transition-all ${
                                isSelected
                                  ? `border-${baseColor} bg-${baseColor}/20`
                                  : isHovered
                                  ? `border-yellow-400 bg-yellow-400/20`
                                  : `border-${baseColor} bg-${baseColor}/10`
                              }`}
                            >
                              <div
                                className={`absolute -top-7 left-0 px-2 py-1 rounded text-xs font-bold ${
                                  isSelected
                                    ? `bg-${baseColor} text-white`
                                    : isHovered
                                    ? 'bg-yellow-400 text-gray-900'
                                    : `bg-${baseColor} text-white`
                                }`}
                              >
                                #{detection.position}
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                  <button
                    onClick={resetUpload}
                    className="mt-4 px-4 py-2 bg-gray-600 text-white rounded hover:bg-gray-700 transition-colors"
                  >
                    Upload Different Image
                  </button>
                </div>
              </div>

              {/* Detection Details Panel */}
              <div className="lg:col-span-1">
                <div className="bg-gray-50 rounded-lg p-4 sticky top-6">
                  <h2 className="text-xl font-bold mb-4 flex items-center gap-2">
                    <Info className="w-5 h-5" />
                    Detection Details
                  </h2>

                  <div className="mb-4 p-3 bg-blue-100 rounded">
                    <p className="text-sm font-semibold text-blue-900">
                      Total Products: {Object.values(groupedDetections).reduce((acc, arr) => acc + arr.length, 0)}
                    </p>
                  </div>

                  {/* Text Extraction Status */}
                  {isExtractingText && (
                    <div className="mb-4 p-3 bg-yellow-100 rounded">
                      <div className="flex items-center gap-2">
                        <Loader2 className="w-4 h-4 text-yellow-600 animate-spin" />
                        <p className="text-sm font-semibold text-yellow-800">Extracting text from detections...</p>
                      </div>
                    </div>
                  )}

                  {selectedProduct ? (
                    <div className="space-y-3">
                      {/* Extracted Text Information */}
                      {currentProductText && (
                        <div className="mb-4 p-3 bg-green-50 rounded border border-green-200">
                          <h3 className="font-semibold text-green-800 mb-2">Extracted Text:</h3>
                          <div className="space-y-2 text-sm">
                            <div>
                              <span className="font-medium text-green-700">Name:</span>
                              <p className="text-green-600">{currentProductText.name}</p>
                            </div>
                            <div>
                              <span className="font-medium text-green-700">Description:</span>
                              <p className="text-green-600">{currentProductText.description}</p>
                            </div>
                            <div>
                              <span className="font-medium text-green-700">Price:</span>
                              <p className="text-green-600">{currentProductText.price}</p>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Bounding box details from Roboflow (raw detection values) */}
                      {selectedProduct && (
                        <div className="mb-4 p-3 bg-gray-50 rounded border border-gray-200 text-sm">
                          <h4 className="font-semibold text-gray-800 mb-1">Bounding Box (Roboflow coords)</h4>
                          <div className="text-gray-700">
                            <p>X: {Math.round(selectedProduct.x)}</p>
                            <p>Y: {Math.round(selectedProduct.y)}</p>
                            <p>Width: {Math.round(selectedProduct.width)}</p>
                            <p>Height: {Math.round(selectedProduct.height)}</p>
                          </div>
                        </div>
                      )}

                      {/* Cropped Image before upscaling */}
                      {croppedImage && (
                        <div className="mb-4 flex flex-col items-center gap-2">
                          <img
                            src={croppedImage}
                            alt={`Product ${selectedProduct.position} - Cropped`}
                            className="rounded-lg border border-gray-300 w-full sm:max-w-[250px] md:max-w-[350px] lg:max-w-[400px] object-contain bg-white"
                          />
                          <div className="flex gap-2">
                            <a
                              href={croppedImage}
                              download={`product-${selectedProduct.position}-cropped.png`}
                              className="px-3 py-1 bg-blue-600 text-white rounded hover:bg-blue-700 transition-colors text-sm"
                            >
                              Download Cropped
                            </a>
                          </div>
                        </div>
                      )}
                      {/* Upscaled & background removed image */}
                      {isUpscaling ? (
                        <div className="mb-4 flex justify-center">
                          <div className="text-center">
                            <Loader2 className="w-8 h-8 text-blue-500 mx-auto mb-2 animate-spin" />
                            <p className="text-xs text-gray-600">Upscaling image...</p>
                          </div>
                        </div>
                      ) : upscaledImage ? (
                        <div className="mb-4 flex flex-col items-center gap-2">
                          <img
                            src={upscaledImage}
                            alt={`Product ${selectedProduct.position} - Upscaled & BG Removed`}
                            className="rounded-lg border border-gray-300 w-full sm:max-w-[250px] md:max-w-[350px] lg:max-w-[400px] object-contain bg-white"
                          />
                          <div className="flex gap-2">
                            <a
                              href={upscaledImage}
                              download={`product-${selectedProduct.position}-upscaled.png`}
                              className="px-3 py-1 bg-green-600 text-white rounded hover:bg-green-700 transition-colors text-sm"
                            >
                              Download Upscaled
                            </a>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div className="text-center py-8 text-gray-500">
                      <p className="text-sm">Click on any bounding box to view details</p>
                    </div>
                  )}

                  {/* Extracted Text Summary */}
                  {!isExtractingText && Object.keys(extractedText).some(key => extractedText[key].length > 0) && (
                    <div className="mt-6 p-3 bg-purple-50 rounded border border-purple-200">
                      <h3 className="font-semibold text-purple-800 mb-2">All Extracted Text:</h3>
                      <div className="space-y-3 text-sm">
                        {extractedText.names.length > 0 && (
                          <div>
                            <span className="font-medium text-purple-700">Names:</span>
                            {extractedText.names.map((item, index) => (
                              <p key={index} className="text-purple-600">
                                #{item.position}: {item.text}
                              </p>
                            ))}
                          </div>
                        )}
                        {extractedText.descriptions.length > 0 && (
                          <div>
                            <span className="font-medium text-purple-700">Descriptions:</span>
                            {extractedText.descriptions.map((item, index) => (
                              <p key={index} className="text-purple-600">
                                #{item.position}: {item.text}
                              </p>
                            ))}
                          </div>
                        )}
                        {extractedText.prices.length > 0 && (
                          <div>
                            <span className="font-medium text-purple-700">Prices:</span>
                            {extractedText.prices.map((item, index) => (
                              <p key={index} className="text-purple-600">
                                #{item.position}: {item.text}
                              </p>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* No Detections Message */}
          {image && !loading && Object.keys(groupedDetections).length === 0 && !error && (
            <div className="p-12 text-center">
              <p className="text-xl font-semibold text-gray-700 mb-4">No products detected in this image</p>
              <button
                onClick={resetUpload}
                className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
              >
                Try Another Image
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ProductDetectionViewer;