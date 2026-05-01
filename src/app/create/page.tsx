"use client";

import { Suspense, useState, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Header from "@/components/Header";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/lib/supabase";
import { saveEnvironment, getEnvironment } from "@/lib/store";
import {
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
  MAX_FILE_COUNT,
  isSafeFilename,
} from "@/lib/fileLimits";
import type { EnvironmentFile, ExecutionMode, Task } from "@/lib/types";
import {
  X,
  Plus,
  Upload,
  Sparkles,
  Loader2,
  ChevronUp,
  ChevronDown,
  Trash2,
  GripVertical,
  Lightbulb,
  Save,
  Cpu,
  Cloud,
  Zap,
  FileText,
  Wand2,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";

// ═══════════════════════════════════════════
// Templates
// ═══════════════════════════════════════════

interface TemplateData {
  name: string;
  description: string;
  packages: string[];
  starterCode: string;
  files: EnvironmentFile[];
  tasks: Partial<Task>[];
}

const TEMPLATES: Record<string, TemplateData> = {
  blank: {
    name: "",
    description: "",
    packages: [],
    starterCode: "# Write your code here\n",
    files: [],
    tasks: [],
  },
  "data-science": {
    name: "Data Science Lab",
    description:
      "Pre-loaded with Pandas, NumPy, and Matplotlib for data analysis exercises.",
    packages: ["pandas", "numpy", "matplotlib", "seaborn"],
    starterCode: `import pandas as pd
import numpy as np
import matplotlib.pyplot as plt

data = {
    'month': ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'],
    'sales': [120, 135, 148, 162, 171, 195],
    'expenses': [80, 95, 88, 105, 98, 112]
}
df = pd.DataFrame(data)
print("Dataset Overview:")
print(df.describe())
print(f"\\nTotal Revenue: $" + str(df['sales'].sum()))
`,
    files: [],
    tasks: [
      {
        title: "Load & Explore Data",
        instructions:
          "Create the sample DataFrame and use `.head()`, `.describe()`, and `.info()` to explore it. Print the total revenue.",
        starterCode: `import pandas as pd\nimport numpy as np\n\n# Create the DataFrame and explore it\n`,
        expectedOutput: "Dataset Overview:",
      },
      {
        title: "Visualize the Data",
        instructions:
          "Create a bar chart comparing monthly sales vs expenses using Matplotlib. Label axes and add a legend.",
        starterCode: `import matplotlib.pyplot as plt\nimport pandas as pd\n\n# Create your visualization here\n`,
        expectedOutput: "",
      },
    ],
  },
  "bio-simulation": {
    name: "Virus Spread Simulation",
    description:
      "SIR model simulation for epidemiology. Students adjust parameters and observe outcomes.",
    packages: ["numpy", "matplotlib", "scipy"],
    starterCode: `import numpy as np\nimport matplotlib.pyplot as plt\nfrom scipy.integrate import odeint\n\nPOPULATION = 10000\nINITIAL_INFECTED = 10\nBETA = 0.3\nGAMMA = 0.1\nDAYS = 200\n`,
    files: [],
    tasks: [
      {
        title: "Understand the SIR Model",
        instructions:
          "Read the SIR model equations. Define the `sir_model` function that takes (y, t, N, beta, gamma) and returns (dSdt, dIdt, dRdt).",
        starterCode: `import numpy as np\nfrom scipy.integrate import odeint\n\ndef sir_model(y, t, N, beta, gamma):\n    # Define the SIR differential equations\n    pass\n`,
        expectedOutput: "",
      },
      {
        title: "Run the Simulation",
        instructions:
          "Use `odeint` to solve the SIR model. Print the peak number of infected and on which day it occurs.",
        starterCode: `# Use your sir_model function to run the simulation\n# Print peak infected count and peak day\n`,
        expectedOutput: "Peak infected:",
      },
      {
        title: "Visualize & Experiment",
        instructions:
          "Plot S, I, R curves. Then try changing BETA to 0.5 and GAMMA to 0.05. What happens to the peak?",
        starterCode: `import matplotlib.pyplot as plt\n\n# Plot the SIR curves\n`,
        expectedOutput: "",
      },
    ],
  },
  statistics: {
    name: "Statistics 101",
    description:
      "Descriptive statistics, distributions, and hypothesis testing.",
    packages: ["numpy", "matplotlib", "scipy"],
    starterCode: `import numpy as np\nimport matplotlib.pyplot as plt\nfrom scipy import stats\n\nnp.random.seed(42)\n`,
    files: [],
    tasks: [
      {
        title: "Generate Sample Data",
        instructions:
          "Generate two arrays of 50 exam scores: Class A (mean=72, std=12) and Class B (mean=78, std=10). Print descriptive stats for both.",
        starterCode: `import numpy as np\nnp.random.seed(42)\n\n# Generate class_a and class_b scores\n`,
        expectedOutput: "Mean:",
      },
      {
        title: "Hypothesis Testing",
        instructions:
          'Run an independent t-test to determine if the difference between classes is statistically significant (p < 0.05). Print the result: "Significant" or "Not significant".',
        starterCode: `from scipy import stats\n\n# Run t-test and interpret the result\n`,
        expectedOutput: "",
      },
    ],
  },
  "dl-exp1-neural-networks": {
    name: "Deep Learning Lab — Exp 1: Neural Networks",
    description:
      "BE CE VIII (CSDL8021). CO1: Implement basic neural network models to learn logic functions. Two tasks: single-layer perceptron for a linearly separable gate, and an MLP for XOR.",
    packages: ["numpy", "matplotlib"],
    starterCode: `# Experiment 1 — Neural Networks
# Pick a task from the left panel to begin.
# Both tasks run fully in your browser via Pyodide (NumPy + Matplotlib).
`,
    files: [],
    tasks: [
      {
        title: "Single-Layer Perceptron — AND Gate",
        instructions: `Implement the classical perceptron learning algorithm to learn the AND gate (linearly separable data).

Theory recap
• A perceptron takes a vector of inputs, computes z = w·x + b, and outputs +1 if z ≥ 0 else -1.
• Learning rule (per sample): w ← w + η(t - y)x ; b ← b + η(t - y)
• Convergence is guaranteed for linearly separable data.

What you need to do
1. Define X (4 rows, 2 cols) and y for the AND gate using the {-1, +1} encoding from the lab manual.
2. Initialise weights = zeros(2), bias = 0, learning_rate = 0.1.
3. Loop for up to 10 epochs. Per sample, compute the prediction with a step activation, apply the update rule, and count errors.
4. Stop early when an entire epoch has zero errors and print "Converged!".
5. After training, print the truth-table comparison so the marker can verify all four predictions match the targets.`,
        starterCode: `import numpy as np

# AND gate truth table (using {-1, +1} encoding from the lab manual)
X = np.array([[-1, -1], [-1,  1], [ 1, -1], [ 1,  1]])
y = np.array([-1, -1, -1, 1])

# TODO 1: initialise weights, bias, learning rate
weights = ...
bias = ...
learning_rate = 0.1

def step(z):
    """Step activation: +1 if z >= 0 else -1."""
    # TODO 2: implement
    pass

# TODO 3: training loop (max 10 epochs, stop on zero errors)
for epoch in range(10):
    pass

# TODO 4: print final predictions vs targets
`,
        expectedOutput: "Converged!",
        hints: [
          "Initialise both weights and bias to zero. The step activation should return 1 if z >= 0 else -1.",
          "Inside the epoch loop, iterate (xi, target) in zip(X, y). Compute pred = step(np.dot(weights, xi) + bias). The update is `update = learning_rate * (target - pred)`; if update != 0 you have an error.",
          "Apply the update to all parameters at once: `weights = weights + update * xi` and `bias = bias + update`. Keep a counter of errors per epoch and break out of the epoch loop when it stays at zero.",
          `Full reference solution:

import numpy as np
X = np.array([[-1,-1],[-1,1],[1,-1],[1,1]])
y = np.array([-1,-1,-1,1])
weights = np.zeros(2); bias = 0.0; lr = 0.1
step = lambda z: 1 if z >= 0 else -1
for epoch in range(10):
    errors = 0
    for xi, t in zip(X, y):
        pred = step(np.dot(weights, xi) + bias)
        upd = lr * (t - pred)
        weights = weights + upd * xi
        bias = bias + upd
        if upd != 0: errors += 1
    print(f"Epoch {epoch+1}: w={weights}, b={bias:.2f}, errors={errors}")
    if errors == 0:
        print("Converged!"); break
print("\\nFinal predictions:")
for xi, t in zip(X, y):
    print(f"x={xi}  target={t}  predicted={step(np.dot(weights, xi) + bias)}")`,
        ],
      },
      {
        title: "Multi-Layer Perceptron — XOR",
        instructions: `XOR is NOT linearly separable, so a single perceptron cannot solve it. Build a 2-2-1 MLP and train it with backpropagation.

Theory recap
• Architecture: 2 input nodes → 2 hidden nodes → 1 output node, sigmoid activations.
• Forward pass:  h = σ(X·W1 + b1) ;  ŷ = σ(h·W2 + b2)
• Backward pass: δ_out = (y - ŷ) · σ'(ŷ) ;  δ_hid = (δ_out · W2ᵀ) · σ'(h)
• Update rule:  Wᵢ ← Wᵢ + η · activation_in.T · δ

What you need to do
1. Build X (4×2) and y (4×1) for XOR using the {0, 1} encoding.
2. Initialise W1 (2×2), b1 (1×2), W2 (2×1), b2 (1×1) with small random values (use np.random.seed(42)).
3. Train for 10 000 epochs at learning_rate = 0.5 with vectorised forward + backward pass.
4. Every 2 000 epochs print the mean-squared error so you can see it drop.
5. After training, print all four XOR predictions rounded to {0, 1} so the marker can verify accuracy.`,
        starterCode: `import numpy as np

np.random.seed(42)

# XOR truth table
X = np.array([[0,0],[0,1],[1,0],[1,1]])
y = np.array([[0],[1],[1],[0]])

def sigmoid(z):
    return 1 / (1 + np.exp(-z))

def sigmoid_deriv(a):
    """a is the sigmoid OUTPUT, not the input."""
    return a * (1 - a)

# TODO 1: initialise W1, b1, W2, b2
W1 = ...
b1 = ...
W2 = ...
b2 = ...

learning_rate = 0.5
epochs = 10000

for epoch in range(epochs):
    # TODO 2: forward pass
    # TODO 3: backward pass
    # TODO 4: update parameters
    if (epoch + 1) % 2000 == 0:
        # TODO 5: print loss
        pass

# TODO 6: print XOR predictions
`,
        expectedOutput: "XOR Predictions",
        hints: [
          "Use np.random.uniform(-1, 1, shape) for W1 (2,2) and W2 (2,1). Bias vectors b1 and b2 can start as zeros with shapes (1,2) and (1,1).",
          "Forward pass is fully vectorised: `hidden = sigmoid(X @ W1 + b1)` then `output = sigmoid(hidden @ W2 + b2)`. No Python loop needed across the 4 samples.",
          "For backprop the cleanest order is: `error = y - output`, `d_out = error * sigmoid_deriv(output)`, `d_hid = d_out @ W2.T * sigmoid_deriv(hidden)`. Then update `W2 += hidden.T @ d_out * lr` and `W1 += X.T @ d_hid * lr` (and the biases with `np.sum(..., axis=0, keepdims=True)`).",
          `Full reference solution:

import numpy as np
np.random.seed(42)
X = np.array([[0,0],[0,1],[1,0],[1,1]])
y = np.array([[0],[1],[1],[0]])
sigmoid = lambda z: 1/(1+np.exp(-z))
sigmoid_deriv = lambda a: a*(1-a)
W1 = np.random.uniform(-1,1,(2,2)); b1 = np.zeros((1,2))
W2 = np.random.uniform(-1,1,(2,1)); b2 = np.zeros((1,1))
lr = 0.5
for epoch in range(10000):
    hidden = sigmoid(X @ W1 + b1)
    output = sigmoid(hidden @ W2 + b2)
    error = y - output
    d_out = error * sigmoid_deriv(output)
    d_hid = d_out @ W2.T * sigmoid_deriv(hidden)
    W2 += hidden.T @ d_out * lr
    b2 += np.sum(d_out, axis=0, keepdims=True) * lr
    W1 += X.T @ d_hid * lr
    b1 += np.sum(d_hid, axis=0, keepdims=True) * lr
    if (epoch+1) % 2000 == 0:
        print(f"Epoch {epoch+1}, MSE: {np.mean(error**2):.6f}")
print("\\nXOR Predictions:")
for xi, t in zip(X, y):
    h = sigmoid(xi @ W1 + b1)
    o = sigmoid(h @ W2 + b2)
    print(f"x={xi}  target={t[0]}  prob={o[0][0]:.4f}  -> {1 if o[0][0]>=0.5 else 0}")`,
        ],
      },
      {
        title: "Post-Lab Questions",
        instructions: `Answer the two post-lab questions from the manual. You can use this code cell as a scratchpad — drawings/diagrams go in your written submission.

Q1. Inputs (x1, x2) with targets ±1; x2 is never negative. A fully-connected MLP with step activations classifies with 100% accuracy. Weights ∈ {-5, 0, +5}; biases are 0 or +ve multiples of 5.
   (a) Minimum number of hidden layers and minimum hidden nodes per layer?
   (b) Equations of the decision boundaries.
   (c) All weights & biases at every node, with steps shown. Draw the minimal architecture (x1 leftmost; hidden nodes ordered by ascending bias).

Q2. Binary classification problem from the manual figure.
   (a) How many perceptrons and layers for 100% accuracy?
   (b) Sketch the MLP with weights and biases.

Use this cell to verify your proposed weights against the truth table — print the predicted output for each input and confirm it matches the target.`,
        starterCode: `import numpy as np

# Use this cell to verify the weights you derived for Q1 / Q2.
# Example skeleton for a 2-2-1 step-MLP:

def step(z, b):
    return 1 if z >= b else -1

def predict(x, W1, b1_arr, W2, b2):
    h = np.array([step(np.dot(W1[i], x), b1_arr[i]) for i in range(W1.shape[0])])
    return step(np.dot(W2, h), b2)

# TODO: fill in your weights/biases for Q1 and run through the points
`,
        expectedOutput: "",
        hints: [
          "Q1 hint: x2 is never negative means the data lives in the upper half-plane. One hidden layer with 2 nodes is enough — each hidden node carves out one half-plane, the output node ANDs (or ORs) them.",
          "Q1 hint: try W1 = [[+5, -5], [-5, +5]] with biases like 0 and +5 for the hidden layer, then a +5/+5 OR-style output node. Run your `predict` function over all training points and check it matches every target.",
          "Q2 hint: count the linear pieces of the decision boundary in the figure — that's the number of hidden perceptrons. The output layer combines those half-planes (AND for an intersection of regions, OR for a union).",
        ],
      },
    ],
  },
};

// ═══════════════════════════════════════════
// Component
// ═══════════════════════════════════════════

export default function CreatePage() {
  return (
    <Suspense
      fallback={
        <>
          <Header />
          <main className="flex flex-1 items-center justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-[#89b4fa]" />
          </main>
        </>
      }
    >
      <CreateEnvironment />
    </Suspense>
  );
}

function CreateEnvironment() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const editId = searchParams.get("edit");

  const { user, loading: authLoading } = useAuth();

  useEffect(() => {
    if (!authLoading && !user) router.push("/login");
  }, [user, authLoading, router]);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [language, setLanguage] = useState<"python" | "javascript" | "sql">("python");
  const [packages, setPackages] = useState<string[]>([]);
  const [packageInput, setPackageInput] = useState("");
  const [starterCode, setStarterCode] = useState("# Write your code here\n");
  const [files, setFiles] = useState<EnvironmentFile[]>([]);
  const [tasks, setTasks] = useState<Partial<Task>[]>([]);
  const [executionMode, setExecutionMode] = useState<ExecutionMode>("auto");
  const [publishing, setPublishing] = useState(false);
  const [loadingEnv, setLoadingEnv] = useState(!!editId);

  // ── PDF → Template (AI-powered) ──
  const [pdfGenerating, setPdfGenerating] = useState(false);
  const [pdfFileName, setPdfFileName] = useState<string | null>(null);
  const [pdfStatus, setPdfStatus] = useState<
    | { kind: "idle" }
    | { kind: "success"; message: string }
    | { kind: "error"; message: string }
  >({ kind: "idle" });

  // Load existing environment for editing
  useEffect(() => {
    if (!editId) return;
    (async () => {
      const env = await getEnvironment(editId);
      if (!env) {
        setLoadingEnv(false);
        return;
      }
      setName(env.name);
      setDescription(env.description);
      setLanguage(env.language);
      setPackages(env.packages);
      setStarterCode(env.starterCode);
      setFiles(env.files);
      setTasks(env.tasks);
      setExecutionMode(env.executionMode || "auto");
      setLoadingEnv(false);
    })();
  }, [editId]);

  // ── Package management ──
  const addPackage = () => {
    const pkg = packageInput.trim().toLowerCase();
    if (pkg && !packages.includes(pkg)) {
      setPackages([...packages, pkg]);
      setPackageInput("");
    }
  };

  const removePackage = (pkg: string) => {
    setPackages(packages.filter((p) => p !== pkg));
  };

  // ── File uploads ──
  // We enforce the same limits the server applies (MAX_FILE_BYTES,
  // MAX_TOTAL_BYTES, MAX_FILE_COUNT, isSafeFilename) so the teacher gets
  // immediate UI feedback instead of a 500 from saveEnvironment. The
  // server-side check still runs — never trust the client.
  const [fileError, setFileError] = useState<string>("");
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    e.target.value = "";
    if (!fileList) return;
    setFileError("");

    setFiles((prev) => {
      // We don't mutate `prev` — async readers append via setFiles((cur) => ...).
      // We only need `prev` here to validate caps before kicking off reads.
      const next = prev;
      let total = prev.reduce(
        (n, f) => n + new Blob([f.content]).size,
        0,
      );

      for (const file of Array.from(fileList)) {
        if (next.length >= MAX_FILE_COUNT) {
          setFileError(
            `You can attach at most ${MAX_FILE_COUNT} files per environment.`,
          );
          break;
        }
        if (file.size > MAX_FILE_BYTES) {
          setFileError(
            `"${file.name}" is ${(file.size / 1024 / 1024).toFixed(2)} MB; max is ${MAX_FILE_BYTES / 1024 / 1024} MB per file. Compress or fetch from a URL at runtime.`,
          );
          continue;
        }
        if (!isSafeFilename(file.name)) {
          setFileError(
            `"${file.name}" has an unsafe name. Use letters, numbers, dots, dashes and underscores only.`,
          );
          continue;
        }
        if (next.some((f) => f.name === file.name)) {
          setFileError(`"${file.name}" is already attached.`);
          continue;
        }
        if (total + file.size > MAX_TOTAL_BYTES) {
          setFileError(
            `Total uploads would exceed ${MAX_TOTAL_BYTES / 1024 / 1024} MB. Drop some files first.`,
          );
          continue;
        }

        // Read async; we only commit when reading actually finishes so a
        // failed read can't leave a phantom row.
        const reader = new FileReader();
        const fname = file.name;
        const ftype = /\.(csv|json|txt)$/i.test(fname)
          ? ("data" as const)
          : ("code" as const);
        reader.onload = () => {
          const content = reader.result as string;
          setFiles((cur) =>
            cur.some((f) => f.name === fname)
              ? cur
              : [...cur, { name: fname, content, type: ftype }],
          );
        };
        reader.onerror = () => {
          setFileError(`Failed to read "${fname}". It might be binary.`);
        };
        reader.readAsText(file);

        // Provisionally count the bytes so the next file in the same
        // selection can't double-count toward the total.
        total += file.size;
      }

      return next;
    });
  };

  // ── Template ──
  const applyTemplate = (key: string) => {
    const t = TEMPLATES[key];
    if (!t) return;
    setName(t.name);
    setDescription(t.description);
    setPackages([...t.packages]);
    setStarterCode(t.starterCode);
    setFiles([...t.files]);
    setTasks(t.tasks.map((task, i) => ({ ...task, order: i })));
  };

  // ── PDF → Template (AI generation) ──
  const handlePdfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset the input so re-uploading the same file still triggers onChange.
    e.target.value = "";
    if (!file) return;

    if (!file.name.toLowerCase().endsWith(".pdf")) {
      setPdfStatus({ kind: "error", message: "Please upload a PDF file." });
      return;
    }

    setPdfFileName(file.name);
    setPdfGenerating(true);
    setPdfStatus({ kind: "idle" });

    try {
      // The PDF endpoint requires teacher auth (it calls Gemini, which
      // costs real money / quota). Pull the access token from Supabase
      // and send it explicitly — the Supabase client doesn't auto-attach
      // the JWT to plain fetch() calls.
      const accessToken = supabase
        ? (await supabase.auth.getSession()).data.session?.access_token
        : null;
      if (!accessToken) {
        throw new Error(
          "You're signed out. Sign in as a teacher to generate templates from PDFs.",
        );
      }

      const fd = new FormData();
      fd.append("file", file);
      fd.append("language", language);

      const res = await fetch("/api/pdf-to-template", {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
        body: fd,
      });

      const json = (await res.json()) as
        | {
            ok: true;
            template: {
              name: string;
              description: string;
              packages: string[];
              starterCode: string;
              tasks: Array<{
                title: string;
                instructions: string;
                starterCode: string;
                expectedOutput: string;
                hints: string[];
              }>;
            };
          }
        | { ok: false; error: string };

      if (!res.ok || !("ok" in json) || !json.ok) {
        const msg =
          ("error" in json && json.error) ||
          `Request failed (${res.status})`;
        throw new Error(msg);
      }

      const t = json.template;
      setName(t.name);
      setDescription(t.description);
      setPackages([...t.packages]);
      setStarterCode(t.starterCode);
      setTasks(t.tasks.map((task, i) => ({ ...task, order: i })));

      setPdfStatus({
        kind: "success",
        message: `Generated ${t.tasks.length} task${
          t.tasks.length === 1 ? "" : "s"
        } from "${file.name}". Review the fields below before publishing.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setPdfStatus({ kind: "error", message: msg });
    } finally {
      setPdfGenerating(false);
    }
  };

  // ── Task management ──
  const addTask = () => {
    setTasks([
      ...tasks,
      {
        title: `Task ${tasks.length + 1}`,
        instructions: "",
        starterCode: "",
        expectedOutput: "",
        hints: [],
        order: tasks.length,
      },
    ]);
  };

  const updateTask = (index: number, field: string, value: string | string[]) => {
    setTasks(tasks.map((t, i) => (i === index ? { ...t, [field]: value } : t)));
  };

  const removeTask = (index: number) => {
    setTasks(tasks.filter((_, i) => i !== index));
  };

  const moveTask = (index: number, direction: -1 | 1) => {
    const newIndex = index + direction;
    if (newIndex < 0 || newIndex >= tasks.length) return;
    const updated = [...tasks];
    [updated[index], updated[newIndex]] = [updated[newIndex], updated[index]];
    setTasks(updated);
  };

  // ── Publish / Update ──
  const handlePublish = async () => {
    if (!name.trim()) {
      alert("Please enter an environment name.");
      return;
    }

    setPublishing(true);
    try {
      const env = await saveEnvironment({
        id: editId || undefined,
        name: name.trim(),
        description: description.trim(),
        language,
        packages,
        files,
        starterCode,
        tasks: tasks as Task[],
        executionMode,
      });

      router.push(`/env/${env.slug}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      console.error("Publish failed:", err);
      alert(`Failed to publish: ${msg}`);
    } finally {
      setPublishing(false);
    }
  };

  // ── Guards ──
  if (authLoading || !user || loadingEnv) {
    return (
      <>
        <Header />
        <main className="flex flex-1 items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-[#89b4fa]" />
        </main>
      </>
    );
  }

  const isEditing = !!editId;

  return (
    <>
      <Header />
      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8">
        <h1 className="mb-2 text-2xl font-bold text-[#cdd6f4]">
          {isEditing ? "Edit Environment" : "Create Environment"}
        </h1>
        <p className="mb-8 text-sm text-[#6c7086]">
          {isEditing
            ? "Update the configuration. Changes apply instantly for new students."
            : "Configure the environment once. Every student who opens the link gets this exact setup."}
        </p>

        {/* ── Generate from PDF (AI) — hide in edit mode ── */}
        {!isEditing && (
          <div className="mb-6">
            <label className="mb-2 flex items-center gap-1.5 text-sm font-medium text-[#a6adc8]">
              <Wand2 className="h-3.5 w-3.5 text-[#cba6f7]" />
              Generate from Experiment PDF
              <span className="ml-1 rounded-md bg-[#cba6f7]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#cba6f7]">
                AI
              </span>
            </label>
            <p className="mb-2 text-xs text-[#585b70]">
              Upload your lab manual PDF — AI reads the theory, sub-problems
              and post-lab questions, then generates a complete template with
              tasks, starter code, expected output and hints. Review before
              publishing.
            </p>

            <label
              className={`flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-dashed bg-[#1e1e2e] px-4 py-4 text-sm transition-colors ${
                pdfGenerating
                  ? "cursor-wait border-[#cba6f7] text-[#cba6f7]"
                  : "border-[#313244] text-[#6c7086] hover:border-[#cba6f7] hover:bg-[#181825] hover:text-[#cdd6f4]"
              }`}
            >
              <div className="flex min-w-0 items-center gap-3">
                {pdfGenerating ? (
                  <Loader2 className="h-5 w-5 shrink-0 animate-spin" />
                ) : (
                  <FileText className="h-5 w-5 shrink-0 text-[#cba6f7]" />
                )}
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    {pdfGenerating
                      ? `Reading "${pdfFileName}" — this takes 10-30 seconds…`
                      : pdfFileName && pdfStatus.kind === "success"
                        ? pdfFileName
                        : "Click to upload an experiment PDF"}
                  </p>
                  <p className="truncate text-xs text-[#585b70]">
                    {pdfGenerating
                      ? "Gemini is extracting tasks, theory, and code scaffolding…"
                      : "PDF up to 18 MB. Text-based PDFs work best (scans need OCR)."}
                  </p>
                </div>
              </div>
              {!pdfGenerating && (
                <span className="hidden rounded-md bg-[#cba6f7]/15 px-2.5 py-1 text-xs font-medium text-[#cba6f7] sm:inline">
                  Choose PDF
                </span>
              )}
              <input
                type="file"
                accept="application/pdf,.pdf"
                onChange={handlePdfUpload}
                disabled={pdfGenerating}
                className="hidden"
              />
            </label>

            {pdfStatus.kind === "success" && (
              <div className="mt-2 flex items-start gap-2 rounded-lg border border-[#a6e3a1]/30 bg-[#a6e3a1]/10 px-3 py-2 text-xs text-[#a6e3a1]">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{pdfStatus.message}</span>
              </div>
            )}
            {pdfStatus.kind === "error" && (
              <div className="mt-2 flex items-start gap-2 rounded-lg border border-[#f38ba8]/30 bg-[#f38ba8]/10 px-3 py-2 text-xs text-[#f38ba8]">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="break-words">{pdfStatus.message}</span>
              </div>
            )}
          </div>
        )}

        {/* ── Templates (hide in edit mode) ── */}
        {!isEditing && (
          <div className="mb-8">
            <label className="mb-2 block text-sm font-medium text-[#a6adc8]">
              Or pick a Quick Start Template
            </label>
            <div className="flex flex-wrap gap-2">
              {Object.entries(TEMPLATES)
                .filter(([k]) => k !== "blank")
                .map(([key, tmpl]) => (
                  <button
                    key={key}
                    onClick={() => applyTemplate(key)}
                    className="flex items-center gap-1.5 rounded-lg border border-[#313244] bg-[#1e1e2e] px-3 py-2 text-sm text-[#cdd6f4] transition-colors hover:border-[#89b4fa] hover:bg-[#181825]"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[#f9e2af]" />
                    {tmpl.name}
                  </button>
                ))}
            </div>
          </div>
        )}

        {/* ── Name & Language ── */}
        <div className="mb-6 grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-sm font-medium text-[#a6adc8]">
              Environment Name <span className="text-[#f38ba8]">*</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., DS101 Air Quality Lab"
              className="w-full rounded-lg border border-[#313244] bg-[#1e1e2e] px-3 py-2.5 text-sm text-[#cdd6f4] placeholder-[#585b70] outline-none transition-colors focus:border-[#89b4fa]"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-medium text-[#a6adc8]">
              Language
            </label>
            <select
              value={language}
              onChange={(e) =>
                setLanguage(e.target.value as "python" | "javascript" | "sql")
              }
              className="w-full rounded-lg border border-[#313244] bg-[#1e1e2e] px-3 py-2.5 text-sm text-[#cdd6f4] outline-none transition-colors focus:border-[#89b4fa]"
            >
              <option value="python">Python</option>
              <option value="javascript">JavaScript</option>
              <option value="sql">SQL</option>
            </select>
          </div>
        </div>

        {/* ── Description ── */}
        <div className="mb-6">
          <label className="mb-1.5 block text-sm font-medium text-[#a6adc8]">
            Description
          </label>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            placeholder="What will students do in this environment?"
            className="w-full rounded-lg border border-[#313244] bg-[#1e1e2e] px-3 py-2.5 text-sm text-[#cdd6f4] placeholder-[#585b70] outline-none transition-colors focus:border-[#89b4fa]"
          />
        </div>

        {/* ── Packages ── */}
        {language === "python" && (
          <div className="mb-6">
            <label className="mb-1.5 block text-sm font-medium text-[#a6adc8]">
              Python Packages
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={packageInput}
                onChange={(e) => setPackageInput(e.target.value)}
                onKeyDown={(e) =>
                  e.key === "Enter" && (e.preventDefault(), addPackage())
                }
                placeholder="e.g., pandas, numpy==1.24.0"
                className="flex-1 rounded-lg border border-[#313244] bg-[#1e1e2e] px-3 py-2.5 text-sm text-[#cdd6f4] placeholder-[#585b70] outline-none transition-colors focus:border-[#89b4fa]"
              />
              <button
                onClick={addPackage}
                className="rounded-lg bg-[#313244] px-4 py-2.5 text-sm font-medium text-[#cdd6f4] transition-colors hover:bg-[#45475a]"
              >
                Add
              </button>
            </div>
            {packages.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {packages.map((pkg) => (
                  <span
                    key={pkg}
                    className="inline-flex items-center gap-1 rounded-md bg-[#313244] px-2.5 py-1 text-xs text-[#cdd6f4]"
                  >
                    {pkg}
                    <button
                      onClick={() => removePackage(pkg)}
                      className="text-[#585b70] hover:text-[#f38ba8]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ── Execution Mode (Python only) ── */}
        {language === "python" && (
          <div className="mb-6">
            <label className="mb-1.5 block text-sm font-medium text-[#a6adc8]">
              Execution Mode
            </label>
            <p className="mb-3 text-xs text-[#585b70]">
              Where student code runs. &quot;Auto&quot; is recommended — picks browser
              unless the code needs features that only work in the cloud.
            </p>
            <div className="grid gap-2 sm:grid-cols-3">
              <ExecModeCard
                active={executionMode === "auto"}
                onClick={() => setExecutionMode("auto")}
                icon={<Zap className="h-4 w-4 text-[#f9e2af]" />}
                title="Auto (recommended)"
                desc="Browser by default, cloud when needed."
                badge="FREE"
                badgeColor="text-[#a6e3a1]"
              />
              <ExecModeCard
                active={executionMode === "browser"}
                onClick={() => setExecutionMode("browser")}
                icon={<Cpu className="h-4 w-4 text-[#89b4fa]" />}
                title="Always Browser"
                desc="Runs via Pyodide in the student's tab. No servers."
                badge="FREE"
                badgeColor="text-[#a6e3a1]"
              />
              <ExecModeCard
                active={executionMode === "cloud"}
                onClick={() => setExecutionMode("cloud")}
                icon={<Cloud className="h-4 w-4 text-[#cba6f7]" />}
                title="Always Cloud"
                desc="Full Python with threads, files, network. Uses server time."
                badge="COMING SOON"
                badgeColor="text-[#f9e2af]"
              />
            </div>

            {executionMode === "cloud" && (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-[#f9e2af]/30 bg-[#f9e2af]/10 px-3 py-2 text-xs text-[#f9e2af]">
                <Cloud className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Cloud execution is being provisioned. Students will see a
                  &quot;coming soon&quot; message when they run code. Switch to
                  Auto or Browser to keep things working today.
                </span>
              </div>
            )}
          </div>
        )}

        {/* ── File Uploads ── */}
        <div className="mb-6">
          <label className="mb-1.5 block text-sm font-medium text-[#a6adc8]">
            Data Files
          </label>
          <p className="mb-2 text-xs text-[#585b70]">
            Upload CSV, JSON, or text files that students will use. Up to{" "}
            {MAX_FILE_COUNT} files, {MAX_FILE_BYTES / 1024 / 1024} MB each,{" "}
            {MAX_TOTAL_BYTES / 1024 / 1024} MB total.
          </p>
          <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-[#313244] bg-[#1e1e2e] px-4 py-4 text-sm text-[#6c7086] transition-colors hover:border-[#89b4fa] hover:text-[#cdd6f4]">
            <Upload className="h-4 w-4" />
            Click to upload files
            <input
              type="file"
              multiple
              accept=".csv,.json,.txt,.py,.js,.sql"
              onChange={handleFileUpload}
              className="hidden"
            />
          </label>
          {fileError && (
            <div className="mt-2 flex items-start gap-2 rounded-md border border-[#f38ba8]/40 bg-[#f38ba8]/10 px-3 py-2 text-xs text-[#f38ba8]">
              <AlertCircle className="mt-0.5 h-3 w-3 flex-shrink-0" />
              <span>{fileError}</span>
            </div>
          )}
          {files.length > 0 && (
            <div className="mt-2 space-y-1">
              {files.map((f, i) => (
                <div
                  key={i}
                  className="flex items-center justify-between rounded-md bg-[#313244] px-3 py-1.5 text-xs"
                >
                  <span className="text-[#cdd6f4]">{f.name}</span>
                  <button
                    onClick={() => setFiles(files.filter((_, j) => j !== i))}
                    className="text-[#585b70] hover:text-[#f38ba8]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* ── Default Starter Code ── */}
        <div className="mb-8">
          <label className="mb-1.5 block text-sm font-medium text-[#a6adc8]">
            Default Starter Code
          </label>
          <p className="mb-2 text-xs text-[#585b70]">
            {tasks.length > 0
              ? "Fallback code when no tasks are active. Each task can have its own starter code below."
              : "This code is pre-loaded when students open the link."}
          </p>
          <textarea
            value={starterCode}
            onChange={(e) => setStarterCode(e.target.value)}
            rows={8}
            spellCheck={false}
            className="w-full rounded-lg border border-[#313244] bg-[#1e1e2e] px-4 py-3 font-mono text-sm text-[#cdd6f4] placeholder-[#585b70] outline-none transition-colors focus:border-[#89b4fa]"
          />
        </div>

        {/* ════════════════════════════════════
            TASK BUILDER
           ════════════════════════════════════ */}
        <div className="mb-8">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-lg font-semibold text-[#cdd6f4]">
                Tasks / Exercises
              </h2>
              <p className="text-xs text-[#585b70]">
                Define sequential tasks students work through. Leave empty for a
                single free-form editor.
              </p>
            </div>
            <button
              onClick={addTask}
              className="flex items-center gap-1.5 rounded-lg bg-[#313244] px-3 py-2 text-sm font-medium text-[#cdd6f4] transition-colors hover:bg-[#45475a]"
            >
              <Plus className="h-4 w-4" />
              Add Task
            </button>
          </div>

          {tasks.length === 0 ? (
            <div className="flex flex-col items-center rounded-xl border border-dashed border-[#313244] py-12">
              <Lightbulb className="mb-3 h-8 w-8 text-[#585b70]" />
              <p className="mb-1 text-sm text-[#6c7086]">No tasks defined</p>
              <p className="mb-4 max-w-sm text-center text-xs text-[#585b70]">
                Students will get a single editor with the starter code above.
                Add tasks to create a guided, multi-step exercise.
              </p>
              <button
                onClick={addTask}
                className="flex items-center gap-1.5 rounded-lg bg-[#89b4fa] px-4 py-2 text-sm font-semibold text-[#1e1e2e] transition-colors hover:bg-[#74c7ec]"
              >
                <Plus className="h-4 w-4" />
                Create First Task
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {tasks.map((task, index) => (
                <TaskCard
                  key={index}
                  index={index}
                  task={task}
                  total={tasks.length}
                  onUpdate={(field, value) => updateTask(index, field, value)}
                  onRemove={() => removeTask(index)}
                  onMove={(dir) => moveTask(index, dir)}
                />
              ))}
            </div>
          )}
        </div>

        {/* ── Publish / Update ── */}
        <div className="flex items-center gap-3 border-t border-[#313244] pt-6">
          <button
            onClick={handlePublish}
            disabled={publishing}
            className="flex items-center gap-2 rounded-lg bg-[#a6e3a1] px-6 py-3 text-sm font-bold text-[#1e1e2e] transition-colors hover:bg-[#94e2d5] disabled:opacity-50"
          >
            {publishing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : isEditing ? (
              <Save className="h-4 w-4" />
            ) : (
              <Plus className="h-4 w-4" />
            )}
            {publishing
              ? "Saving..."
              : isEditing
                ? "Save Changes"
                : "Publish Environment"}
          </button>
          <span className="text-xs text-[#585b70]">
            {isEditing
              ? "Changes apply to all future student sessions."
              : "You'll get a shareable link after publishing."}
          </span>
        </div>
      </main>
    </>
  );
}

// ═══════════════════════════════════════════
// Execution Mode Card
// ═══════════════════════════════════════════

function ExecModeCard({
  active,
  onClick,
  icon,
  title,
  desc,
  badge,
  badgeColor,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  title: string;
  desc: string;
  badge: string;
  badgeColor: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex flex-col gap-1.5 rounded-lg border px-3 py-3 text-left transition-colors ${
        active
          ? "border-[#89b4fa] bg-[#89b4fa]/10"
          : "border-[#313244] bg-[#1e1e2e] hover:border-[#45475a]"
      }`}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          {icon}
          <span className="text-sm font-medium text-[#cdd6f4]">{title}</span>
        </div>
        <span className={`text-[10px] font-semibold ${badgeColor}`}>
          {badge}
        </span>
      </div>
      <p className="text-xs leading-snug text-[#6c7086]">{desc}</p>
    </button>
  );
}

// ═══════════════════════════════════════════
// Task Card Component
// ═══════════════════════════════════════════

function TaskCard({
  index,
  task,
  total,
  onUpdate,
  onRemove,
  onMove,
}: {
  index: number;
  task: Partial<Task>;
  total: number;
  onUpdate: (field: string, value: string | string[]) => void;
  onRemove: () => void;
  onMove: (direction: -1 | 1) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const [hintInput, setHintInput] = useState("");

  const addHint = () => {
    const h = hintInput.trim();
    if (h) {
      onUpdate("hints", [...(task.hints || []), h]);
      setHintInput("");
    }
  };

  const removeHint = (i: number) => {
    onUpdate(
      "hints",
      (task.hints || []).filter((_, j) => j !== i)
    );
  };

  return (
    <div className="rounded-xl border border-[#313244] bg-[#1e1e2e] overflow-hidden">
      {/* Header */}
      <div
        className="flex cursor-pointer items-center gap-3 px-4 py-3 hover:bg-[#181825]"
        onClick={() => setExpanded(!expanded)}
      >
        <GripVertical className="h-4 w-4 shrink-0 text-[#585b70]" />
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#89b4fa] text-xs font-bold text-[#1e1e2e]">
          {index + 1}
        </span>
        <span className="flex-1 text-sm font-medium text-[#cdd6f4]">
          {task.title || `Task ${index + 1}`}
        </span>

        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <button
            onClick={() => onMove(-1)}
            disabled={index === 0}
            className="rounded p-1 text-[#585b70] hover:bg-[#313244] hover:text-[#cdd6f4] disabled:opacity-30"
          >
            <ChevronUp className="h-4 w-4" />
          </button>
          <button
            onClick={() => onMove(1)}
            disabled={index === total - 1}
            className="rounded p-1 text-[#585b70] hover:bg-[#313244] hover:text-[#cdd6f4] disabled:opacity-30"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
          <button
            onClick={onRemove}
            className="rounded p-1 text-[#585b70] hover:bg-[#313244] hover:text-[#f38ba8]"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      {expanded && (
        <div className="space-y-4 border-t border-[#313244] px-4 py-4">
          {/* Title */}
          <div>
            <label className="mb-1 block text-xs font-medium text-[#a6adc8]">
              Title
            </label>
            <input
              type="text"
              value={task.title || ""}
              onChange={(e) => onUpdate("title", e.target.value)}
              placeholder="e.g., Load & Explore the Dataset"
              className="w-full rounded-lg border border-[#313244] bg-[#181825] px-3 py-2 text-sm text-[#cdd6f4] placeholder-[#585b70] outline-none focus:border-[#89b4fa]"
            />
          </div>

          {/* Instructions */}
          <div>
            <label className="mb-1 block text-xs font-medium text-[#a6adc8]">
              Instructions (shown to students)
            </label>
            <textarea
              value={task.instructions || ""}
              onChange={(e) => onUpdate("instructions", e.target.value)}
              rows={3}
              placeholder="Describe what the student should do in this task..."
              className="w-full rounded-lg border border-[#313244] bg-[#181825] px-3 py-2 text-sm text-[#cdd6f4] placeholder-[#585b70] outline-none focus:border-[#89b4fa]"
            />
          </div>

          {/* Starter Code */}
          <div>
            <label className="mb-1 block text-xs font-medium text-[#a6adc8]">
              Starter Code
            </label>
            <textarea
              value={task.starterCode || ""}
              onChange={(e) => onUpdate("starterCode", e.target.value)}
              rows={4}
              spellCheck={false}
              placeholder="# Code pre-loaded for this task"
              className="w-full rounded-lg border border-[#313244] bg-[#181825] px-3 py-2 font-mono text-sm text-[#cdd6f4] placeholder-[#585b70] outline-none focus:border-[#89b4fa]"
            />
          </div>

          {/* Expected Output */}
          <div>
            <label className="mb-1 block text-xs font-medium text-[#a6adc8]">
              Expected Output (optional, for auto-check)
            </label>
            <input
              type="text"
              value={task.expectedOutput || ""}
              onChange={(e) => onUpdate("expectedOutput", e.target.value)}
              placeholder="Text that must appear in output to mark task as complete"
              className="w-full rounded-lg border border-[#313244] bg-[#181825] px-3 py-2 text-sm text-[#cdd6f4] placeholder-[#585b70] outline-none focus:border-[#89b4fa]"
            />
          </div>

          {/* Hints */}
          <div>
            <label className="mb-1 block text-xs font-medium text-[#a6adc8]">
              Hints (optional, revealed one at a time)
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={hintInput}
                onChange={(e) => setHintInput(e.target.value)}
                onKeyDown={(e) =>
                  e.key === "Enter" && (e.preventDefault(), addHint())
                }
                placeholder="Add a hint for stuck students..."
                className="flex-1 rounded-lg border border-[#313244] bg-[#181825] px-3 py-2 text-sm text-[#cdd6f4] placeholder-[#585b70] outline-none focus:border-[#89b4fa]"
              />
              <button
                onClick={addHint}
                className="rounded-lg bg-[#313244] px-3 py-2 text-xs text-[#cdd6f4] hover:bg-[#45475a]"
              >
                Add
              </button>
            </div>
            {(task.hints || []).length > 0 && (
              <div className="mt-2 space-y-1">
                {(task.hints || []).map((hint, i) => (
                  <div
                    key={i}
                    className="flex items-center gap-2 rounded-md bg-[#313244] px-3 py-1.5 text-xs"
                  >
                    <Lightbulb className="h-3 w-3 shrink-0 text-[#f9e2af]" />
                    <span className="flex-1 text-[#cdd6f4]">{hint}</span>
                    <button
                      onClick={() => removeHint(i)}
                      className="text-[#585b70] hover:text-[#f38ba8]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
