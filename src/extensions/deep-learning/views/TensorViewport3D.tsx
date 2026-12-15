import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { AlertTriangle, Box, Camera, RotateCcw } from 'lucide-react';
import { useFlowStore } from '../../../core/store';
import { useThemeStore } from '../../../core/store/theme';
import type { ExtensionRenderContext } from '../../../core/types/extension';
import { formatFlops, formatParamCount } from '../operators';
import {
  buildTensor3DScene,
  computeFitCameraPose,
  type Tensor3DBlock,
  type Tensor3DConnection,
  type Tensor3DSceneData,
} from './tensor3dLayout';
import { registerViewport3DCapture } from './viewport3dCapture';

interface ThreeRenderHandle {
  gl: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.Camera;
}

interface ViewportErrorBoundaryProps {
  onError?: (message: string) => void;
  fallback: (errorMessage: string | null) => ReactNode;
  children: ReactNode;
}

interface ViewportErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

class ViewportErrorBoundary extends Component<ViewportErrorBoundaryProps, ViewportErrorBoundaryState> {
  state: ViewportErrorBoundaryState = { hasError: false, errorMessage: null };

  static getDerivedStateFromError(error: Error): ViewportErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'WebGL 3D 渲染初始化失败',
    };
  }

  componentDidCatch(error: Error): void {
    this.props.onError?.(error.message || 'WebGL 3D 渲染初始化失败');
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return this.props.fallback(this.state.errorMessage);
    }
    return this.props.children;
  }
}

function buildSafeFilename(projectName: string): string {
  const sanitized = projectName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${sanitized || 'model'}-3d.png`;
}

function formatExactShape(block: Tensor3DBlock): string {
  if (block.shape.length === 0) return block.formattedShape || '—';
  return `[${block.shape.join(', ')}] (${block.shape.join(' × ')})`;
}

function StudioGradientBackdrop({ isDark }: { isDark: boolean }) {
  const { domeGeometry, domeMaterial } = useMemo(() => {
    const geometry = new THREE.SphereGeometry(260, 24, 16);
    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTop: { value: new THREE.Color(isDark ? '#1e1b4b' : '#e0e7ff') },
        uMid: { value: new THREE.Color(isDark ? '#0f172a' : '#f8fafc') },
        uBottom: { value: new THREE.Color(isDark ? '#020617' : '#e2e8f0') },
      },
      vertexShader: `
        varying vec3 vWorldPosition;
        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldPosition = worldPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        uniform vec3 uTop;
        uniform vec3 uMid;
        uniform vec3 uBottom;
        varying vec3 vWorldPosition;
        void main() {
          float h = normalize(vWorldPosition).y;
          vec3 col = h >= 0.0
            ? mix(uMid, uTop, pow(clamp(h, 0.0, 1.0), 0.7))
            : mix(uMid, uBottom, pow(clamp(-h, 0.0, 1.0), 0.8));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    return { domeGeometry: geometry, domeMaterial: material };
  }, []);

  useEffect(() => {
    domeMaterial.uniforms.uTop.value.set(isDark ? '#1e1b4b' : '#e0e7ff');
    domeMaterial.uniforms.uMid.value.set(isDark ? '#0f172a' : '#f8fafc');
    domeMaterial.uniforms.uBottom.value.set(isDark ? '#020617' : '#e2e8f0');
  }, [domeMaterial, isDark]);

  useEffect(
    () => () => {
      domeGeometry.dispose();
      domeMaterial.dispose();
    },
    [domeGeometry, domeMaterial],
  );

  return <mesh geometry={domeGeometry} material={domeMaterial} renderOrder={-1} />;
}

function TensorBlockMesh({
  block,
  selected,
  hovered,
  isDark,
  onHover,
  onSelect,
}: {
  block: Tensor3DBlock;
  selected: boolean;
  hovered: boolean;
  isDark: boolean;
  onHover: (nodeId: string | null) => void;
  onSelect: (nodeId: string) => void;
}) {
  const { boxGeometry, edgesGeometry } = useMemo(() => {
    const box = new THREE.BoxGeometry(block.size[0], block.size[1], block.size[2]);
    const edges = new THREE.EdgesGeometry(box);
    return { boxGeometry: box, edgesGeometry: edges };
  }, [block.size[0], block.size[1], block.size[2]]);

  useEffect(
    () => () => {
      boxGeometry.dispose();
      edgesGeometry.dispose();
    },
    [boxGeometry, edgesGeometry],
  );

  const isError = block.status === 'error';
  const isPending = block.status === 'pending';
  const fillColor = isError ? '#ef4444' : block.color;
  const edgeColor = selected
    ? '#6366f1'
    : isError
      ? '#991b1b'
      : hovered
        ? (isDark ? '#f8fafc' : '#0f172a')
        : (isDark ? '#94a3b8' : '#334155');
  const emissiveColor = selected ? '#6366f1' : isError ? '#dc2626' : block.color;
  const emissiveIntensity = selected ? 0.45 : hovered ? 0.24 : isError ? 0.18 : (isDark ? 0.1 : 0.04);
  const opacity = isPending ? 0.42 : selected ? 0.96 : 0.88;

  return (
    <group position={block.position}>
      <mesh
        geometry={boxGeometry}
        onPointerOver={(event) => {
          event.stopPropagation();
          onHover(block.nodeId);
        }}
        onPointerOut={(event) => {
          event.stopPropagation();
          onHover(null);
        }}
        onClick={(event) => {
          event.stopPropagation();
          onSelect(block.nodeId);
        }}
      >
        <meshStandardMaterial
          color={fillColor}
          emissive={emissiveColor}
          emissiveIntensity={emissiveIntensity}
          transparent
          opacity={opacity}
          roughness={0.38}
          metalness={0.08}
        />
      </mesh>
      <lineSegments geometry={edgesGeometry}>
        <lineBasicMaterial color={edgeColor} transparent opacity={selected || hovered ? 1 : 0.65} />
      </lineSegments>
    </group>
  );
}

function TensorConnectionTube({ connection }: { connection: Tensor3DConnection }) {
  const { tubeGeometry, arrowPosition, arrowQuaternion } = useMemo(() => {
    const start = new THREE.Vector3(...connection.from);
    const end = new THREE.Vector3(...connection.to);
    const span = start.distanceTo(end);

    let curve: THREE.Curve<THREE.Vector3>;
    if (connection.isSkipArc) {
      const control = connection.controlPoint
        ? new THREE.Vector3(...connection.controlPoint)
        : new THREE.Vector3(
            (start.x + end.x) / 2,
            Math.max(start.y, end.y) + Math.max(1.8, span * 0.28),
            (start.z + end.z) / 2 + 0.6,
          );
      curve = new THREE.QuadraticBezierCurve3(start, control, end);
    } else {
      const mid = new THREE.Vector3(
        (start.x + end.x) / 2,
        (start.y + end.y) / 2,
        (start.z + end.z) / 2,
      );
      curve = new THREE.QuadraticBezierCurve3(start, mid, end);
    }

    const radius = connection.isSkipArc ? 0.055 : 0.032;
    const tube = new THREE.TubeGeometry(curve, connection.isSkipArc ? 32 : 16, radius, 8, false);
    const tangent = curve.getTangent(1).normalize();
    const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), tangent);
    return {
      tubeGeometry: tube,
      arrowPosition: [end.x, end.y, end.z] as [number, number, number],
      arrowQuaternion: quaternion,
    };
  }, [
    connection.from[0],
    connection.from[1],
    connection.from[2],
    connection.to[0],
    connection.to[1],
    connection.to[2],
    connection.controlPoint?.[0],
    connection.controlPoint?.[1],
    connection.controlPoint?.[2],
    connection.isSkipArc,
  ]);

  useEffect(
    () => () => {
      tubeGeometry.dispose();
    },
    [tubeGeometry],
  );

  const color = connection.color || (connection.isSkipArc ? '#f59e0b' : '#94a3b8');

  return (
    <group>
      <mesh geometry={tubeGeometry}>
        <meshStandardMaterial
          color={color}
          emissive={connection.isSkipArc ? color : '#000000'}
          emissiveIntensity={connection.isSkipArc ? 0.22 : 0}
          roughness={0.45}
          metalness={0.1}
        />
      </mesh>
      <mesh position={arrowPosition} quaternion={arrowQuaternion}>
        <coneGeometry args={[connection.isSkipArc ? 0.12 : 0.08, connection.isSkipArc ? 0.26 : 0.2, 10]} />
        <meshStandardMaterial color={color} roughness={0.45} />
      </mesh>
    </group>
  );
}

function SceneRig({
  sceneData,
  fitKey,
  selectedNodeId,
  resetRevision,
  hoveredNodeId,
  isDark,
  onHover,
  onSelect,
  onRendererReady,
}: {
  sceneData: Tensor3DSceneData;
  fitKey: string;
  selectedNodeId: string | null;
  resetRevision: number;
  hoveredNodeId: string | null;
  isDark: boolean;
  onHover: (nodeId: string | null) => void;
  onSelect: (nodeId: string) => void;
  onRendererReady: (handle: ThreeRenderHandle) => void;
}) {
  const { gl, scene, camera, size } = useThree();
  const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null);
  const pendingFitRef = useRef(true);
  const wasHiddenRef = useRef(false);
  const userInteractedRef = useRef(false);
  const lastSizeRef = useRef({ width: 0, height: 0 });
  const lastTriggerRef = useRef({ fitKey: '', resetRevision: -1 });
  const focusAnimRef = useRef<{
    active: boolean;
    target: THREE.Vector3;
    cameraGoal?: THREE.Vector3;
  }>({
    active: false,
    target: new THREE.Vector3(...sceneData.center),
  });

  useEffect(() => {
    onRendererReady({ gl, scene, camera });
  }, [gl, scene, camera, onRendererReady]);

  useEffect(() => {
    if (
      lastTriggerRef.current.fitKey !== fitKey
      || lastTriggerRef.current.resetRevision !== resetRevision
    ) {
      lastTriggerRef.current = { fitKey, resetRevision };
      userInteractedRef.current = false;
      pendingFitRef.current = true;
    }

    if (size.width <= 0 || size.height <= 0) {
      wasHiddenRef.current = true;
      lastSizeRef.current = { width: size.width, height: size.height };
      return;
    }

    const sizeChanged = lastSizeRef.current.width !== size.width || lastSizeRef.current.height !== size.height;
    lastSizeRef.current = { width: size.width, height: size.height };

    const restoredFromHidden = wasHiddenRef.current;
    if (restoredFromHidden) {
      wasHiddenRef.current = false;
      pendingFitRef.current = true;
    } else if (sizeChanged && !userInteractedRef.current) {
      pendingFitRef.current = true;
    }

    if (!pendingFitRef.current) return;

    const aspect = size.width / Math.max(size.height, 1);
    const fovDeg = camera instanceof THREE.PerspectiveCamera ? camera.fov : 45;

    if (sceneData.blocks.length === 0) {
      if (camera instanceof THREE.PerspectiveCamera) {
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
      }
      controlsRef.current?.update();
      pendingFitRef.current = false;
      return;
    }

    const pose = computeFitCameraPose(sceneData.bounds, aspect, fovDeg);
    focusAnimRef.current.active = false;
    focusAnimRef.current.cameraGoal = undefined;
    camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
    if (camera instanceof THREE.PerspectiveCamera) {
      camera.aspect = aspect;
      camera.far = Math.max(pose.far, 100);
      camera.updateProjectionMatrix();
    }
    if (controlsRef.current) {
      controlsRef.current.target.set(pose.target[0], pose.target[1], pose.target[2]);
      controlsRef.current.maxDistance = Math.max(pose.maxDistance, 40);
      controlsRef.current.update();
    } else {
      camera.lookAt(pose.target[0], pose.target[1], pose.target[2]);
    }
    pendingFitRef.current = false;
  }, [camera, fitKey, resetRevision, sceneData, size.height, size.width]);

  useEffect(() => {
    if (!selectedNodeId || pendingFitRef.current) return;
    const targetBlock = sceneData.blocks.find((block) => block.nodeId === selectedNodeId);
    if (!targetBlock) return;
    focusAnimRef.current = {
      active: true,
      target: new THREE.Vector3(...targetBlock.position),
    };
  }, [selectedNodeId, sceneData.blocks]);

  useFrame((_, delta) => {
    const controls = controlsRef.current;
    if (!controls || !focusAnimRef.current.active) return;

    const alpha = Math.min(1, delta * 7);
    const desiredTarget = focusAnimRef.current.target;

    if (focusAnimRef.current.cameraGoal) {
      camera.position.lerp(focusAnimRef.current.cameraGoal, alpha);
      controls.target.lerp(desiredTarget, alpha);
      controls.update();
      if (
        controls.target.distanceTo(desiredTarget) < 0.03
        && camera.position.distanceTo(focusAnimRef.current.cameraGoal) < 0.05
      ) {
        camera.position.copy(focusAnimRef.current.cameraGoal);
        controls.target.copy(desiredTarget);
        controls.update();
        focusAnimRef.current.active = false;
      }
      return;
    }

    const previousTarget = controls.target.clone();
    const nextTarget = previousTarget.clone().lerp(desiredTarget, alpha);
    const shift = nextTarget.clone().sub(previousTarget);
    camera.position.add(shift);
    controls.target.copy(nextTarget);
    controls.update();

    if (controls.target.distanceTo(desiredTarget) < 0.02) {
      const finalShift = desiredTarget.clone().sub(controls.target);
      camera.position.add(finalShift);
      controls.target.copy(desiredTarget);
      controls.update();
      focusAnimRef.current.active = false;
    }
  });

  const gridSpan = Math.max(sceneData.spanX, sceneData.bounds.size[2], 12);
  const gridSize = Math.max(24, Math.ceil(gridSpan * 1.8));
  const gridY = sceneData.blocks.length > 0 ? Math.min(-2.6, sceneData.bounds.min[1] - 0.8) : -2.6;

  return (
    <>
      <color attach="background" args={[isDark ? '#0f172a' : '#f1f5f9']} />
      <StudioGradientBackdrop isDark={isDark} />
      <ambientLight intensity={isDark ? 0.72 : 0.84} />
      <hemisphereLight
        args={[isDark ? '#818cf8' : '#e0e7ff', isDark ? '#0f172a' : '#cbd5e1', isDark ? 0.55 : 0.48]}
      />
      <directionalLight position={[12, 18, 14]} intensity={isDark ? 1.05 : 0.95} />
      <directionalLight position={[-10, -6, -10]} intensity={isDark ? 0.42 : 0.35} />
      <gridHelper
        args={[
          gridSize,
          Math.min(60, gridSize),
          isDark ? '#475569' : '#cbd5e1',
          isDark ? '#1e293b' : '#e2e8f0',
        ]}
        position={[sceneData.center[0], gridY, sceneData.center[2]]}
      />

      {sceneData.connections.map((connection) => (
        <TensorConnectionTube key={connection.edgeId} connection={connection} />
      ))}

      {sceneData.blocks.map((block) => (
        <TensorBlockMesh
          key={block.nodeId}
          block={block}
          selected={selectedNodeId === block.nodeId}
          hovered={hoveredNodeId === block.nodeId}
          isDark={isDark}
          onHover={onHover}
          onSelect={onSelect}
        />
      ))}

      <OrbitControls
        ref={controlsRef}
        makeDefault
        enableDamping
        dampingFactor={0.08}
        minDistance={1.5}
        maxDistance={200}
        onStart={() => {
          focusAnimRef.current.active = false;
          userInteractedRef.current = true;
        }}
      />
    </>
  );
}

export function TensorViewport3D({ evaluation }: ExtensionRenderContext) {
  const nodes = useFlowStore((state) => state.nodes);
  const edges = useFlowStore((state) => state.edges);
  const storeEvaluation = useFlowStore((state) => state.evaluation);
  const selection = useFlowStore((state) => state.selection);
  const projectId = useFlowStore((state) => state.metadata.id);
  const viewportRevision = useFlowStore((state) => state.viewportRevision);
  const projectName = useFlowStore((state) => state.metadata.name);
  const theme = useThemeStore((state) => state.theme);
  const isDark = theme === 'dark';

  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [resetRevision, setResetRevision] = useState(0);
  const [contextLost, setContextLost] = useState(false);
  const [webglUnsupported, setWebglUnsupported] = useState(() => (
    typeof window === 'undefined' || typeof WebGLRenderingContext === 'undefined'
  ));
  const rendererRef = useRef<ThreeRenderHandle | null>(null);
  const canvasDomRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const contextCleanupRef = useRef<(() => void) | null>(null);
  const unmountingRef = useRef(false);

  const activeEvaluation = evaluation ?? storeEvaluation;
  const sceneData = useMemo(
    () => buildTensor3DScene(nodes, edges, activeEvaluation),
    [nodes, edges, activeEvaluation],
  );
  const fitKey = `${projectId}:${viewportRevision}:${sceneData.blocks.length}`;

  const selectedNodeId = selection.primary?.kind === 'node'
    ? selection.primary.id
    : (selection.nodeIds[0] ?? null);

  const hoveredBlock = useMemo(
    () => (hoveredNodeId ? sceneData.blocks.find((block) => block.nodeId === hoveredNodeId) : undefined),
    [hoveredNodeId, sceneData.blocks],
  );

  useEffect(() => {
    document.body.style.cursor = hoveredNodeId ? 'pointer' : '';
    return () => {
      document.body.style.cursor = '';
    };
  }, [hoveredNodeId]);

  useEffect(() => {
    unmountingRef.current = false;
    return () => {
      unmountingRef.current = true;
      contextCleanupRef.current?.();
      contextCleanupRef.current = null;
      const handle = rendererRef.current;
      rendererRef.current = null;
      canvasDomRef.current = null;
      if (handle) {
        try {
          handle.gl.renderLists?.dispose();
          handle.gl.dispose();
          handle.gl.forceContextLoss();
        } catch {
          // Ignore disposal errors when WebGL context is already gone.
        }
      }
    };
  }, []);

  const handleRendererReady = useCallback((handle: ThreeRenderHandle) => {
    rendererRef.current = handle;
    const gl = handle.gl as THREE.WebGLRenderer & {
      __dlIdempotentForceContextLoss?: boolean;
      __dlContextLostFlag?: boolean;
    };
    if (!gl.__dlIdempotentForceContextLoss) {
      const originalForceContextLoss = gl.forceContextLoss.bind(gl);
      gl.__dlContextLostFlag = Boolean(gl.getContext()?.isContextLost?.());
      gl.forceContextLoss = () => {
        if (gl.__dlContextLostFlag || gl.getContext()?.isContextLost?.()) {
          return;
        }
        gl.__dlContextLostFlag = true;
        originalForceContextLoss();
      };
      gl.__dlIdempotentForceContextLoss = true;
    }

    const domElement = gl.domElement;
    if (canvasDomRef.current === domElement) return;
    contextCleanupRef.current?.();
    canvasDomRef.current = domElement;
    const handleLost = (event: Event) => {
      event.preventDefault();
      gl.__dlContextLostFlag = true;
      if (unmountingRef.current) return;
      setContextLost(true);
    };
    const handleRestored = () => {
      gl.__dlContextLostFlag = false;
      if (unmountingRef.current) return;
      setContextLost(false);
    };
    domElement.addEventListener('webglcontextlost', handleLost);
    domElement.addEventListener('webglcontextrestored', handleRestored);
    contextCleanupRef.current = () => {
      domElement.removeEventListener('webglcontextlost', handleLost);
      domElement.removeEventListener('webglcontextrestored', handleRestored);
    };
  }, []);

  const handleSelectBlock = useCallback((nodeId: string) => {
    const store = useFlowStore.getState();
    store.selectItem('node', nodeId, false);
    store.requestFocusNode(nodeId);
  }, []);

  const capturePngDataUrl = useCallback((): string | null => {
    const handle = rendererRef.current;
    const container = containerRef.current;
    if (!handle || !container || contextLost || webglUnsupported) return null;
    const canvas = handle.gl.domElement;
    if (!canvas.isConnected || container.offsetParent === null) return null;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    handle.gl.render(handle.scene, handle.camera);
    return canvas.toDataURL('image/png');
  }, [contextLost, webglUnsupported]);

  useEffect(() => registerViewport3DCapture(capturePngDataUrl), [capturePngDataUrl]);

  const handleExportPng = useCallback(() => {
    const dataUrl = capturePngDataUrl();
    if (!dataUrl) return;
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = buildSafeFilename(projectName);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }, [capturePngDataUrl, projectName]);

  const renderFallback = (message: string | null) => (
    <div className="flex h-full flex-col items-center justify-center gap-2 bg-slate-50 px-4 text-center text-xs text-slate-500 dark:bg-slate-900 dark:text-slate-400">
      <AlertTriangle size={20} className="text-amber-500" />
      <div className="font-semibold text-slate-700 dark:text-slate-200">3D WebGL 视口不可用</div>
      <div className="max-w-xs text-[11px] leading-5 text-slate-500 dark:text-slate-400">
        {message ?? '当前浏览器或无头环境未提供可用 WebGL 上下文，2D 算子画布与代码工作台仍可正常使用。'}
      </div>
    </div>
  );

  return (
    <div
      ref={containerRef}
      className="relative flex h-full min-h-0 flex-col bg-gradient-to-b from-slate-50 via-indigo-50/30 to-slate-100 dark:from-slate-950 dark:via-slate-900 dark:to-indigo-950/40"
      data-testid="tensor-viewport-3d"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-white px-2.5 py-1.5 dark:border-slate-700/80 dark:bg-slate-900">
        <div className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
          <Box size={13} className="text-indigo-500 dark:text-indigo-400" />
          <span className="font-medium text-slate-800 dark:text-slate-100">{sceneData.blocks.length} 层张量</span>
          <span className="text-slate-300 dark:text-slate-600">·</span>
          <span>{sceneData.connections.filter((connection) => connection.isSkipArc).length} 跳连</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setResetRevision((current) => current + 1)}
            disabled={webglUnsupported || contextLost || sceneData.blocks.length === 0}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            <RotateCcw size={12} />
            重置视角
          </button>
          <button
            type="button"
            onClick={handleExportPng}
            disabled={webglUnsupported || contextLost || sceneData.blocks.length === 0}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-medium text-indigo-700 transition-colors hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-indigo-700/60 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-900/70"
          >
            <Camera size={12} />
            导出 3D 视图 PNG
          </button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1">
        {webglUnsupported || contextLost ? (
          renderFallback(contextLost ? 'WebGL 上下文已丢失，请尝试刷新或重新启用扩展。' : null)
        ) : (
          <ViewportErrorBoundary
            onError={() => setWebglUnsupported(true)}
            fallback={renderFallback}
          >
            <Canvas
              dpr={[1, 2]}
              camera={{ fov: 45, near: 0.1, far: 300, position: [0, 6, 14] }}
              gl={{ preserveDrawingBuffer: true, antialias: true }}
              onCreated={({ gl, scene, camera }) => {
                handleRendererReady({ gl, scene, camera });
              }}
              onPointerMissed={() => setHoveredNodeId(null)}
            >
              <SceneRig
                sceneData={sceneData}
                fitKey={fitKey}
                selectedNodeId={selectedNodeId}
                resetRevision={resetRevision}
                hoveredNodeId={hoveredNodeId}
                isDark={isDark}
                onHover={setHoveredNodeId}
                onSelect={handleSelectBlock}
                onRendererReady={handleRendererReady}
              />
            </Canvas>
          </ViewportErrorBoundary>
        )}

        {sceneData.blocks.length === 0 ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-6 text-center">
            <div className="rounded-xl border border-slate-200/80 bg-white/90 px-4 py-3 text-[11px] leading-5 text-slate-600 shadow-sm backdrop-blur-sm dark:border-slate-700 dark:bg-slate-900/90 dark:text-slate-300">
              暂无深度学习算子节点，可从左侧面板拖入算子或通过顶部「预设模板」一键加载网络。
            </div>
          </div>
        ) : null}

        {hoveredBlock ? (
          <div
            className="pointer-events-none absolute left-2.5 top-2.5 z-20 w-64 rounded-xl border border-slate-200 bg-white/95 p-3 text-[11px] shadow-lg backdrop-blur-sm dark:border-slate-700 dark:bg-slate-900/95"
            data-testid="tensor-3d-hover-card"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: hoveredBlock.color }}
                />
                <span className="truncate font-semibold text-slate-800 dark:text-slate-100">{hoveredBlock.label}</span>
              </div>
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${
                  hoveredBlock.status === 'error'
                    ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300'
                    : hoveredBlock.status === 'pending'
                      ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300'
                      : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300'
                }`}
              >
                {hoveredBlock.status}
              </span>
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
              {hoveredBlock.operatorType} · {hoveredBlock.category}
            </div>
            <div className="mt-2 space-y-1 border-t border-slate-100 pt-1.5 text-[11px] dark:border-slate-800">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">精确维度</span>
                <span className="font-mono font-semibold text-indigo-700 dark:text-indigo-300">{formatExactShape(hoveredBlock)}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">参数量</span>
                <span className="tabular-nums font-medium text-slate-700 dark:text-slate-200">
                  {formatParamCount(hoveredBlock.paramsCount)} ({hoveredBlock.paramsCount.toLocaleString()})
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">计算量</span>
                <span className="tabular-nums font-medium text-slate-700 dark:text-slate-200">
                  {formatFlops(hoveredBlock.flops)} ({hoveredBlock.flops.toLocaleString()})
                </span>
              </div>
            </div>
          </div>
        ) : null}

        <div className="pointer-events-none absolute bottom-2 left-2.5 z-10 rounded-md border border-slate-200/80 bg-white/90 px-2 py-1 text-[11px] text-slate-600 backdrop-blur-sm dark:border-slate-700 dark:bg-slate-900/90 dark:text-slate-300">
          左键旋转 · 右键平移 · 滚轮缩放 · 点击方块聚焦 2D 节点
        </div>
      </div>
    </div>
  );
}
