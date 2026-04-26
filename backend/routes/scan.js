const express = require('express');
const router = express.Router();
const multer = require('multer');
const axios = require('axios');
const authMiddleware = require('../middleware/auth');
const { ScanHistory } = require('../models/DataModels');
const User = require('../models/User');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Hanya file gambar yang diizinkan'), false);
    }
  }
});

// Data fallback (jika AI service belum aktif / simulasi)
const WASTE_DATA = {
  plastik: {
    carbonScore: 1.8,
    steps: ['Cuci bersih dari sisa makanan', 'Pisahkan tutup botol dan label', 'Kumpulkan di bank sampah atau drop box daur ulang'],
    tips: 'Botol PET bisa didaur ulang menjadi serat pakaian!'
  },
  organik: {
    carbonScore: 0.3,
    steps: ['Pisahkan dari sampah anorganik', 'Bisa dijadikan kompos rumahan', 'Campurkan 1:1 dengan daun kering kering'],
    tips: '1 kg sampah organik = 0.5 kg kompos berkualitas tinggi'
  },
  kertas: {
    carbonScore: 0.9,
    steps: ['Pastikan tidak terlalu kotor atau berminyak', 'Lipat dan kumpulkan jadi bundel', 'Setor ke pengepul kertas bekas'],
    tips: 'Mendaur ulang 1 ton kertas menyelamatkan 17 pohon!'
  },
  logam: {
    carbonScore: 2.1,
    steps: ['Bilas kaleng dari sisa makanan', 'Gepengkan untuk hemat tempat', 'Setor ke bank sampah atau pengepul besi'],
    tips: 'Aluminium bisa didaur ulang 100% tanpa kehilangan kualitas'
  },
  kaca: {
    carbonScore: 0.6,
    steps: ['Cuci bersih botol atau pecahan kaca', 'Bungkus pecahan kaca dengan koran', 'Setor ke bank sampah khusus kaca'],
    tips: 'Kaca bisa didaur ulang tanpa batas!'
  },
  b3: {
    carbonScore: 3.5,
    steps: ['JANGAN buang ke tempat sampah biasa!', 'Kumpulkan di wadah tertutup aman', 'Setor ke drop point B3 terdekat (DLHK)'],
    tips: 'Baterai bekas bisa mencemari tanah selama 50 tahun!'
  }
};

const CLASSES = Object.keys(WASTE_DATA);
const ECO_POINTS_PER_SCAN = 20;

// ─── POST /api/scan ────────────────────────────────────────────────
router.post('/', authMiddleware, upload.single('image'), async (req, res) => {
  try {
    let result;

    // Coba kirim ke AI service
    if (process.env.AI_SERVICE_URL && req.file) {
      try {
        const FormData = require('form-data');
        const formData = new FormData();
        formData.append('file', req.file.buffer, {
          filename: req.file.originalname,
          contentType: req.file.mimetype
        });
        const aiRes = await axios.post(
          `${process.env.AI_SERVICE_URL}/predict`,
          formData,
          { headers: formData.getHeaders(), timeout: 10000 }
        );
        result = aiRes.data;
      } catch (aiErr) {
        console.log('AI service tidak tersedia, menggunakan simulasi');
      }
    }

    // Fallback simulasi
    if (!result) {
      const randomClass = CLASSES[Math.floor(Math.random() * CLASSES.length)];
      const wasteInfo = WASTE_DATA[randomClass];
      result = {
        class: randomClass,
        confidence: (Math.random() * 15 + 82).toFixed(1),
        carbon_score: wasteInfo.carbonScore,
        steps: wasteInfo.steps,
        tips: wasteInfo.tips
      };
    }

    // Simpan ke database
    const scan = await ScanHistory.create({
      userId: req.user._id,
      wasteType: result.class,
      confidence: parseFloat(result.confidence),
      carbonScore: result.carbon_score,
      steps: result.steps
    });

    // Update stats user
    await User.findByIdAndUpdate(req.user._id, {
      $inc: {
        totalScans: 1,
        ecoPoints: ECO_POINTS_PER_SCAN,
        carbonSaved: result.carbon_score * 0.3
      }
    });

    res.json({
      scanId: scan._id,
      wasteType: result.class,
      confidence: result.confidence,
      carbonScore: result.carbon_score,
      steps: result.steps,
      tips: result.tips || WASTE_DATA[result.class]?.tips,
      pointsEarned: ECO_POINTS_PER_SCAN
    });
  } catch (err) {
    console.error('Scan error:', err);
    res.status(500).json({ error: 'Gagal memproses gambar. Coba lagi.' });
  }
});

// ─── GET /api/scan/history ─────────────────────────────────────────
router.get('/history', authMiddleware, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const skip = (page - 1) * limit;

    const [scans, total] = await Promise.all([
      ScanHistory.find({ userId: req.user._id })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      ScanHistory.countDocuments({ userId: req.user._id })
    ]);

    res.json({ scans, total, page, totalPages: Math.ceil(total / limit) });
  } catch (err) {
    res.status(500).json({ error: 'Gagal mengambil riwayat.' });
  }
});

module.exports = router;
