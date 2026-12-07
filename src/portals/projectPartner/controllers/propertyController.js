import db from "#db";
import {
  resolveListingFields,
  withListingFields,
  pickBasicDetails,
  isBuyListingType,
  LISTING_IMAGE_KEYS,
  toPropertyTypeJson,
  listingValidationError,
  parseImageList,
  BUY_LISTING_REMOVED_MESSAGE,
} from "#utils/propertyListing.js";
import moment from "moment-timezone";
import { collectPropertyColumns } from "#utils/propertyColumns.js";
import fs from "fs";
import path from "path";
import csv from "csv-parser";
import { parsePropertyType } from "#utils/parsePropertyType.js";
import { convertImagesToWebp } from "#utils/convertImagesToWebp.js";
import { sanitize } from "#utils/sanitize.js";
import { deleteFromS3, uploadToS3 } from "#utils/imageUpload.js";
import { convertSingleImageToWebp } from "#utils/convertSingleImageToWebp.js";
import {
  parsePropertyVideoLinks,
  pickPropertyVideoLinkUpdates,
} from "#utils/videoLinks.js";

function toSlug(text) {
  return text
    .toLowerCase() // Convert to lowercase
    .trim() // Remove leading/trailing spaces
    .replace(/[^a-z0-9\s-]/g, "") // Remove special characters
    .replace(/\s+/g, "-") // Replace spaces with hyphens
    .replace(/-+/g, "-"); // Replace multiple hyphens with single
}

const calculateEMI = (principal, rate = 9, years = 20) => {
  const monthlyRate = rate / 12 / 100;
  const months = years * 12;

  if (monthlyRate === 0) return principal / months;

  const emi =
    (principal * monthlyRate * Math.pow(1 + monthlyRate, months)) /
    (Math.pow(1 + monthlyRate, months) - 1);

  return Math.round(emi);
};

// **Fetch All Properties**
export const getAll = (req, res) => {
  const partnerId = req.projectPartnerUser?.id;

  if (!partnerId) {
    return res.status(401).json({ message: "Unauthorized Access" });
  }

  const sql = `
    SELECT 
      properties.*,
      builders.company_name,

      /* Likes */
      COUNT(DISTINCT w.guest_user_id) AS likes,

      /* Views */
      COALESCE(pa.views,0) AS views,

      /* Shares */
      COALESCE(pa.share,0) AS shares,

      /* Calls */
      COALESCE(pa.calls,0) AS calls,

      /* WhatsApp */
      COALESCE(pa.whatsapp_enquiry,0) AS whatsapp

    FROM properties

    LEFT JOIN builders 
      ON properties.builderid = builders.builderid 

    LEFT JOIN user_property_wishlist w
      ON w.property_id = properties.propertyid

    LEFT JOIN property_analytics pa
      ON pa.property_id = properties.propertyid

    WHERE properties.projectpartnerid = ?

    GROUP BY properties.propertyid
    ORDER BY properties.propertyid DESC
  `;

  db.query(sql, [partnerId], (err, result) => {
    if (err) {
      console.error("Error fetching properties:", err);
      return res.status(500).json({ message: "Database error", error: err });
    }

    const formatted = result.map((row) => ({
      ...row,
      likes: Number(row.likes) || 0,
      views: Number(row.views) || 0,
      shares: Number(row.shares) || 0,
      calls: Number(row.calls) || 0,
      whatsapp: Number(row.whatsapp) || 0,
      created_at: moment
        .utc(row.created_at)
        .tz("Asia/Kolkata")
        .format("DD MMM YYYY | hh:mm A"),
      updated_at: moment
        .utc(row.updated_at)
        .tz("Asia/Kolkata")
        .format("DD MMM YYYY | hh:mm A"),
    }));

    res.json(formatted);
  });
};

// **Fetch All Properties**
export const getAllOld = (req, res) => {
  const partnerId = req.projectPartnerUser?.id;
  if (!partnerId) {
    return res.status(401).json({ message: "Unauthorized Access" });
  }
  const sql = `SELECT properties.*, builders.company_name FROM properties 
               LEFT JOIN builders ON properties.builderid = builders.builderid 
               WHERE properties.projectpartnerid = ? 
               ORDER BY properties.propertyid DESC`;
  db.query(sql, [partnerId], (err, result) => {
    if (err) {
      console.error("Error fetching properties:", err);
      return res.status(500).json({ message: "Database error", error: err });
    }
    const formatted = result.map((row) => ({
      ...row,
      created_at: moment
        .utc(row.created_at)
        .tz("Asia/Kolkata")
        .format("DD MMM YYYY | hh:mm A"),
      updated_at: moment
        .utc(row.updated_at)
        .tz("Asia/Kolkata")
        .format("DD MMM YYYY | hh:mm A"),
    }));

    res.json(formatted);
  });
};

// **Fetch Single Property by ID**
export const getById = (req, res) => {
  const Id = parseInt(req.params.id);
  if (isNaN(Id)) {
    return res.status(400).json({ message: "Invalid Property ID" });
  }

  const sql = `
    SELECT
      properties.*,
      properties.contact AS propertyContact,
      properties.email AS propertyEmail,
      builders.company_name,
      onboardingpartner.fullname,
      onboardingpartner.contact,
      onboardingpartner.email,
      onboardingpartner.city AS partnerCity
    FROM properties
    LEFT JOIN builders ON builders.builderid = properties.builderid
    LEFT JOIN onboardingpartner ON properties.partnerid = onboardingpartner.partnerid
    WHERE properties.propertyid = ?
    ORDER BY properties.propertyid DESC;
  `;

  db.query(sql, [Id], (err, result) => {
    if (err) {
      console.error("Error fetching property:", err);
      return res.status(500).json({ message: "Database error", error: err });
    }

    if (result.length === 0) {
      return res.status(404).json({ message: "Property not found" });
    }

    // safely parse JSON fields
    const formatted = result.map((row) => {
      const parsedType = parsePropertyType(row.propertyType);

      return withListingFields({
        ...row,
        propertyType: parsedType,
      });
    });

    res.json(formatted[0]);
  });
};

export const checkPropertyName = (req, res) => {
  try {
    let { propertyName } = req.body;

    if (!propertyName || propertyName.trim() === "") {
      return res.status(400).json({
        success: false,
        unique: null,
        message: "Property Name",
      });
    }

    propertyName = propertyName.trim();
    // Case-insensitive check
    const sql =
      "SELECT propertyid FROM properties WHERE LOWER(propertyName) = LOWER(?) LIMIT 1";

    db.query(sql, [propertyName], (err, rows) => {
      if (err) {
        console.error("Error checking property name:", err);
        return res.status(500).json({
          success: false,
          unique: null,
          message: "Server error while checking property name",
        });
      }

      if (rows.length > 0) {
        return res.status(200).json({
          success: true,
          unique: false,
          message: "Property Name already exists",
        });
      }

      return res.status(200).json({
        success: true,
        unique: true,
        message: "Property Name is available",
      });
    });
  } catch (error) {
    console.error("Unexpected error:", error);
    return res.status(500).json({
      success: false,
      unique: null,
      message: "Unexpected server error",
    });
  }
};

export const addProperty = async (req, res) => {
  try {
    const currentdate = moment().format("YYYY-MM-DD HH:mm:ss");
    const partnerId = req.projectPartnerUser?.id;

    if (!partnerId) {
      return res.status(401).json({ message: "Unauthorized Access" });
    }

    const {
      propertyCategory,
      propertyName,
      totalSalesPrice,
      totalOfferPrice,
      builtUpArea,
      carpetArea,
      state,
      city,
    } = req.body;

    /*  Required validation */
    if (!propertyCategory || !propertyName || !state || !city) {
      return res.status(400).json({
        message: "Property name, category, city, and state are required",
      });
    }

    /* ---------- DUPLICATE PROPERTY CHECK ---------- */
    db.query(
      "SELECT propertyid FROM properties WHERE propertyName = ?",
      [propertyName],
      async (err, result) => {
        if (err)
          return res
            .status(500)
            .json({ message: "Database error", error: err });

        if (result.length > 0) {
          return res
            .status(409)
            .json({ message: "Property name already exists!" });
        }

        /* ---------- CONVERT IMAGES TO WebP ---------- */
        const files = await convertImagesToWebp(req.files);

        /* ---------- UPLOAD IMAGES TO S3 (FIELD-WISE) ---------- */
        const uploadFieldToS3 = async (field) => {
          if (!files || !files[field]) return null;

          const urls = [];
          for (const file of files[field]) {
            const url = await uploadToS3(file);
            urls.push(url);
          }
          return JSON.stringify(urls);
        };

        const frontView = await uploadFieldToS3("frontView");
        const sideView = await uploadFieldToS3("sideView");
        const kitchenView = await uploadFieldToS3("kitchenView");
        const hallView = await uploadFieldToS3("hallView");
        const bedroomView = await uploadFieldToS3("bedroomView");
        const bathroomView = await uploadFieldToS3("bathroomView");
        const balconyView = await uploadFieldToS3("balconyView");
        const nearestLandmark = await uploadFieldToS3("nearestLandmark");
        const developedAmenities = await uploadFieldToS3("developedAmenities");

        /* ---------- INSERT PROPERTY ---------- */
        const insertSQL = `
          INSERT INTO properties (
            projectpartnerid, propertyCategory,
            propertyName, totalSalesPrice,
            totalOfferPrice, builtUpArea, carpetArea,
            state, city,
            frontView, sideView, kitchenView, hallView,
            bedroomView, bathroomView, balconyView,
            nearestLandmark, developedAmenities, seoSlug,
            updated_at, created_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;

        const values = [
          partnerId,
          propertyCategory,
          propertyName,
          totalSalesPrice,
          totalOfferPrice,
          builtUpArea,
          carpetArea,
          state,
          city,
          frontView,
          sideView,
          kitchenView,
          hallView,
          bedroomView,
          bathroomView,
          balconyView,
          nearestLandmark,
          developedAmenities,
          toSlug(propertyName),
          currentdate,
          currentdate,
        ];

        db.query(insertSQL, values, (err, insertResult) => {
          if (err)
            return res
              .status(500)
              .json({ message: "Insert failed", error: err });

          const newPropertyId = insertResult.insertId;

          /* ---------- GENERATE propertyCityId ---------- */
          db.query(
            "SELECT cityNACL FROM cities WHERE city = ? LIMIT 1",
            [city],
            (err2, cityResult) => {
              if (err2)
                return res
                  .status(500)
                  .json({ message: "City lookup failed", error: err2 });

              if (cityResult.length === 0)
                return res
                  .status(404)
                  .json({ message: "City not found in database" });

              const cityNACL = cityResult[0].cityNACL;
              const propertyCityId = `${cityNACL}-${newPropertyId}`;

              db.query(
                "UPDATE properties SET propertyCityId = ? WHERE propertyid = ?",
                [propertyCityId, newPropertyId],
                (err3) => {
                  if (err3)
                    return res.status(500).json({
                      message: "Failed to update propertyCityId",
                      error: err3,
                    });

                  return res.status(201).json({
                    message: "Property added successfully",
                    id: newPropertyId,
                    propertyCityId,
                  });
                },
              );
            },
          );
        });
      },
    );
  } catch (error) {
    console.error("Add property error:", error);
    return res.status(500).json({
      message: "Server error",
      error,
    });
  }
};

/** approve value of a property saved as a draft (web and mobile "Save draft") */
const DRAFT_STATE = "Draft";

/** The client asked to save as draft (JSON true or the string "true") */
const wantsDraft = (body) => body?.saveAsDraft === true || body?.saveAsDraft === "true";

export const v2AddProperty = async (req, res) => {
  if (isBuyListingType(req.body?.listingType)) {
    return res.status(400).json({ message: BUY_LISTING_REMOVED_MESSAGE });
  }
  const currentdate = moment().format("YYYY-MM-DD HH:mm:ss");
  const partnerId = req.projectPartnerUser?.id;

  if (!partnerId) {
    return res.status(401).json({ message: "Unauthorized Access" });
  }

  const {
    propertyCategory,
    listingType,
    propertyKind,
    propertyName,
    totalSalesPrice,
    totalOfferPrice,
    builtUpArea,
    carpetArea,
    state,
    city,
    pincode,
    address,
    latitude,
    longitude,
    projectBy,
    contact,
    email,
    videoLink,
    instagramReelLink,

    propertyType,
  } = req.body;

  // A draft keeps whatever the partner has filled so far. Only the name is required.
  const saveAsDraft = wantsDraft(req.body);

  if (!propertyName || (!saveAsDraft && (!propertyCategory || !state || !city))) {
    return res.status(400).json({
      message: saveAsDraft
        ? "Property name is required to save a draft"
        : "Property name, category, city, and state are required",
    });
  }

  // Full checks only when publishing; a draft can be saved with partial data
  if (!saveAsDraft) {
    const validationError = listingValidationError({
      contact,
      pincode,
      address,
      latitude,
      longitude,
      frontView: req.body.frontView,
      offerPrice: totalOfferPrice,
      area: builtUpArea || carpetArea,
    });
    if (validationError) {
      return res.status(400).json({ message: validationError });
    }
  }

  const listing = resolveListingFields({
    listingType,
    propertyKind,
    propertyCategory,
  });
  // Every field the listing forms have, saved the same way for admin, partner and website
  const collected = collectPropertyColumns(req.body, { mode: "add", privileged: true });
  if (collected.error) {
    return res.status(400).json({ message: collected.error });
  }

  try {
    // 1. Duplicate check
    const [existing] = await db
      .promise()
      .query(
        "SELECT propertyid FROM properties WHERE propertyName = ? OR seoSlug = ? LIMIT 1",
        [propertyName, toSlug(propertyName)],
      );

    if (existing.length > 0) {
      return res.status(409).json({ message: "Property name already exists!" });
    }

    // 2. City lookup BEFORE insert. A draft may have no city yet; its propertyCityId is set on publish.
    let cityNACL = null;
    if (city) {
      const [cityResult] = await db
        .promise()
        .query("SELECT cityNACL FROM cities WHERE city = ? LIMIT 1", [city]);
      if (cityResult.length) {
        cityNACL = cityResult[0].cityNACL;
      } else if (!saveAsDraft) {
        return res.status(404).json({ message: "City not found in database" });
      }
    } else if (!saveAsDraft) {
      return res.status(400).json({ message: "City is required" });
    }

    // 3. Insert + propertyCityId update inside a transaction
    const conn = await db.promise().getConnection();
    try {
      await conn.beginTransaction();

      const emiPrincipal = Number(totalOfferPrice) || Number(totalSalesPrice);
      const imageValue = (v) =>
        JSON.stringify((Array.isArray(v) ? v : v ? [v] : []).filter(Boolean));

      const row = {
        projectpartnerid: partnerId,
        propertyCategory,
        listingType: listing.listingType,
        propertyKind: listing.propertyKind,
        propertyName,
        state,
        city,
        emi: emiPrincipal > 0 ? calculateEMI(emiPrincipal) : null,
        seoSlug: toSlug(propertyName),
        updated_at: currentdate,
        created_at: currentdate,
      };
      collected.columns.forEach((column, i) => {
        row[column] = collected.values[i];
      });
      // Drafts are hidden from the website and from admin review until published
      if (saveAsDraft) row.approve = DRAFT_STATE;

      const columns = Object.keys(row);
      const [insertResult] = await conn.query(
        `INSERT INTO properties (${columns.join(", ")})
         VALUES (${columns.map(() => "?").join(", ")})`,
        columns.map((column) => row[column]),
      );

      const newPropertyId = insertResult.insertId;
      if (!newPropertyId)
        throw new Error("Insert did not return a valid insertId");

      let propertyCityId = null;
      if (cityNACL) {
        propertyCityId = `${cityNACL}-${newPropertyId}`;
        const [updateResult] = await conn.query(
          "UPDATE properties SET propertyCityId = ? WHERE propertyid = ?",
          [propertyCityId, newPropertyId],
        );

        if (updateResult.affectedRows === 0) {
          throw new Error("Failed to store propertyCityId — no rows updated");
        }
      }

      await conn.commit();
      conn.release();

      return res.status(201).json({
        message: saveAsDraft ? "Draft saved" : "Property added successfully",
        id: newPropertyId,
        propertyCityId,
        draft: saveAsDraft,
      });
    } catch (txError) {
      await conn.rollback();
      conn.release();
      console.error("v2AddProperty transaction rolled back:", txError);
      return res.status(500).json({
        message: txError.message || "Failed to save property",
        error: txError.message,
      });
    }
  } catch (error) {
    console.error("v2AddProperty error:", error);
    return res.status(500).json({
      message: "Internal server error",
      error: error.message || error,
    });
  }
};

// ADD property controller
export const addPropertyOld = async (req, res) => {
  const currentdate = moment().format("YYYY-MM-DD HH:mm:ss");
  const partnerId = req.projectPartnerUser?.id;

  if (!partnerId) {
    return res.status(401).json({ message: "Unauthorized Access" });
  }

  // Convert uploaded images to WebP
  const files = await convertImagesToWebp(req.files);

  const {
    builderid,
    projectBy,
    possessionDate,
    propertyCategory,
    propertyApprovedBy,
    propertyName,
    address,
    state,
    city,
    pincode,
    location,
    distanceFromCityCenter,
    latitude,
    longitude,
    totalSalesPrice,
    totalOfferPrice,
    stampDuty,
    registrationFee,
    gst,
    advocateFee,
    msebWater,
    maintenance,
    other,
    tags,
    propertyType,
    builtYear,
    ownershipType,
    builtUpArea,
    carpetArea,
    parkingAvailability,
    totalFloors,
    floorNo,
    loanAvailability,
    propertyFacing,
    reraRegistered,
    furnishing,
    waterSupply,
    powerBackup,
    locationFeature,
    sizeAreaFeature,
    parkingFeature,
    terraceFeature,
    ageOfPropertyFeature,
    amenitiesFeature,
    propertyStatusFeature,
    smartHomeFeature,
    securityBenefit,
    primeLocationBenefit,
    rentalIncomeBenefit,
    qualityBenefit,
    capitalAppreciationBenefit,
    ecofriendlyBenefit,
  } = req.body;

  try {
    // Upload each image to S3 and convert to URL
    const uploadImagesToS3 = async (fieldFiles) => {
      if (!fieldFiles) return null;
      const uploadedUrls = [];
      for (const file of fieldFiles) {
        const url = await uploadToS3(file);
        uploadedUrls.push(url);
      }
      return JSON.stringify(uploadedUrls);
    };

    const frontView = await uploadImagesToS3(files.frontView);
    const sideView = await uploadImagesToS3(files.sideView);
    const kitchenView = await uploadImagesToS3(files.kitchenView);
    const hallView = await uploadImagesToS3(files.hallView);
    const bedroomView = await uploadImagesToS3(files.bedroomView);
    const bathroomView = await uploadImagesToS3(files.bathroomView);
    const balconyView = await uploadImagesToS3(files.balconyView);
    const nearestLandmark = await uploadImagesToS3(files.nearestLandmark);
    const developedAmenities = await uploadImagesToS3(files.developedAmenities);

    // Check if property name already exists
    db.query(
      "SELECT propertyid FROM properties WHERE propertyName = ?",
      [propertyName],
      (err, existing) => {
        if (err) return res.status(500).json({ error: err });
        if (existing.length > 0)
          return res
            .status(409)
            .json({ message: "Property name already exists!" });

        // Generate EMI
        const interestRate = 0.08 / 12;
        const tenureMonths = 240;
        const emi = Math.round(
          (totalOfferPrice *
            interestRate *
            Math.pow(1 + interestRate, tenureMonths)) /
            (Math.pow(1 + interestRate, tenureMonths) - 1),
        );

        // Handle possession date formatting
        let formattedDate = null;
        if (
          possessionDate &&
          moment(
            possessionDate,
            ["YYYY-MM-DD", moment.ISO_8601],
            true,
          ).isValid()
        ) {
          formattedDate = moment(possessionDate).format("YYYY-MM-DD");
        }

        // Convert propertyType to array
        const propertyTypeArray = Array.isArray(propertyType)
          ? propertyType
          : propertyType?.split(",").map((x) => x.trim());
        const propertyTypeJson = JSON.stringify(propertyTypeArray);

        const insertSQL = `
          INSERT INTO properties (
            projectpartnerid, builderid, projectBy, possessionDate, propertyCategory, propertyApprovedBy, propertyName, 
            address, state, city, pincode, location, distanceFromCityCenter, latitude, longitude, 
            totalSalesPrice, totalOfferPrice, emi, stampDuty, registrationFee, gst, advocateFee,
            msebWater, maintenance, other, tags, propertyType, builtYear, ownershipType, builtUpArea, carpetArea,
            parkingAvailability, totalFloors, floorNo, loanAvailability, propertyFacing, reraRegistered, furnishing,
            waterSupply, powerBackup, locationFeature, sizeAreaFeature, parkingFeature, terraceFeature,
            ageOfPropertyFeature, amenitiesFeature, propertyStatusFeature, smartHomeFeature,
            securityBenefit, primeLocationBenefit, rentalIncomeBenefit, qualityBenefit,
            capitalAppreciationBenefit, ecofriendlyBenefit,
            frontView, sideView, kitchenView, hallView, bedroomView, bathroomView, balconyView,
            nearestLandmark, developedAmenities, seoSlug, updated_at, created_at
          )
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `;

        const values = [
          partnerId,
          builderid,
          projectBy,
          formattedDate,
          propertyCategory,
          propertyApprovedBy,
          propertyName,
          address,
          state,
          city,
          pincode,
          location,
          distanceFromCityCenter,
          latitude,
          longitude,
          totalSalesPrice,
          totalOfferPrice,
          emi,
          stampDuty,
          registrationFee,
          gst,
          advocateFee,
          msebWater,
          maintenance,
          other,
          tags,
          propertyTypeJson,
          builtYear,
          ownershipType,
          builtUpArea,
          carpetArea,
          parkingAvailability,
          totalFloors,
          floorNo,
          loanAvailability,
          propertyFacing,
          reraRegistered,
          furnishing,
          waterSupply,
          powerBackup,
          locationFeature,
          sizeAreaFeature,
          parkingFeature,
          terraceFeature,
          ageOfPropertyFeature,
          amenitiesFeature,
          propertyStatusFeature,
          smartHomeFeature,
          securityBenefit,
          primeLocationBenefit,
          rentalIncomeBenefit,
          qualityBenefit,
          capitalAppreciationBenefit,
          ecofriendlyBenefit,
          frontView,
          sideView,
          kitchenView,
          hallView,
          bedroomView,
          bathroomView,
          balconyView,
          nearestLandmark,
          developedAmenities,
          toSlug(propertyName),
          currentdate,
          currentdate,
        ];

        db.query(insertSQL, values, (err, result) => {
          if (err)
            return res
              .status(500)
              .json({ message: "Insert failed", error: err });

          const newPropertyId = result.insertId;

          // Generate propertyCityId
          db.query(
            "SELECT cityNACL FROM cities WHERE city = ? LIMIT 1",
            [city],
            (err2, cityResult) => {
              if (err2) return res.status(500).json({ error: err2 });
              if (!cityResult.length)
                return res.status(404).json({ message: "City not found" });

              const cityNACL = cityResult[0].cityNACL;
              const propertyCityId = `${cityNACL}-${newPropertyId}`;

              db.query(
                "UPDATE properties SET propertyCityId = ? WHERE propertyid = ?",
                [propertyCityId, newPropertyId],
                (err3) => {
                  if (err3) return res.status(500).json({ error: err3 });

                  return res.status(201).json({
                    message: "Property added successfully",
                    id: newPropertyId,
                    propertyCityId,
                  });
                },
              );
            },
          );
        });
      },
    );
  } catch (uploadErr) {
    console.error("S3 upload error:", uploadErr);
    return res
      .status(500)
      .json({ message: "Image upload failed", error: uploadErr });
  }
};

export const v2Update = async (req, res) => {
  if (isBuyListingType(req.body?.listingType)) {
    return res.status(400).json({ message: BUY_LISTING_REMOVED_MESSAGE });
  }
  const currentdate = moment().format("YYYY-MM-DD HH:mm:ss");
  const Id = req.params.id;

  if (!Id || !Number.isInteger(Number(Id)) || Number(Id) <= 0) {
    return res.status(400).json({ message: "Invalid property ID" });
  }

  // Reject a bad email / contact / pincode before any database work
  const earlyCheck = collectPropertyColumns(req.body, { mode: "edit", privileged: true });
  if (earlyCheck.error) {
    return res.status(400).json({ message: earlyCheck.error });
  }

  const {
    builderid,
    projectBy,
    possessionDate,
    propertyCategory,
    listingType,
    propertyKind,
    propertyApprovedBy,
    propertyName,
    address,
    state,
    city,
    pincode,
    location,
    distanceFromCityCenter,
    latitude,
    longitude,
    contact,
    email,
    totalSalesPrice,
    totalOfferPrice,
    stampDuty,
    registrationFee,
    gst,
    advocateFee,
    msebWater,
    maintenance,
    other,
    tags,
    propertyType,
    builtYear,
    ownershipType,
    builtUpArea,
    carpetArea,
    parkingAvailability,
    totalFloors,
    floorNo,
    loanAvailability,
    propertyFacing,
    reraRegistered,
    furnishing,
    waterSupply,
    powerBackup,
    locationFeature,
    sizeAreaFeature,
    parkingFeature,
    terraceFeature,
    ageOfPropertyFeature,
    amenitiesFeature,
    propertyStatusFeature,
    smartHomeFeature,
    securityBenefit,
    primeLocationBenefit,
    rentalIncomeBenefit,
    qualityBenefit,
    capitalAppreciationBenefit,
    ecofriendlyBenefit,

    // images from frontend (URLs)
    frontView = [],
    sideView = [],
    kitchenView = [],
    hallView = [],
    bedroomView = [],
    bathroomView = [],
    balconyView = [],
    nearestLandmark = [],
    developedAmenities = [],
  } = req.body;

  const videoLinkUpdates = pickPropertyVideoLinkUpdates(req.body);
  if (videoLinkUpdates.error) {
    return res.status(400).json({ message: videoLinkUpdates.error });
  }

  // EMI
  const emi = calculateEMI(Number(totalOfferPrice));

  // Possession Date
  let formattedPossessionDate = null;
  if (possessionDate && moment(possessionDate).isValid()) {
    formattedPossessionDate = moment(possessionDate).format("YYYY-MM-DD");
  }

  // Property Type
  const propertyTypeArray = Array.isArray(propertyType)
    ? propertyType
    : typeof propertyType === "string"
      ? propertyType.split(",").map((i) => i.trim())
      : [];

  const propertyTypeJson = JSON.stringify(propertyTypeArray);

  // Fetch existing property
  db.query(
    "SELECT * FROM properties WHERE propertyid = ?",
    [Id],
    async (err, result) => {
      if (err)
        return res.status(500).json({ message: "Database error", error: err });

      if (result.length === 0)
        return res.status(404).json({ message: "Property not found" });

      const existing = result[0];

      // Drafts: saved with partial data. Saving a draft again keeps it a draft;
      // a normal save of a draft publishes it, so the full checks apply then.
      const existingIsDraft = existing.approve === DRAFT_STATE;
      const keepAsDraft = wantsDraft(req.body);
      if (keepAsDraft && !existingIsDraft) {
        return res.status(409).json({
          message: "Only a draft can be saved as a draft. Publish the property instead.",
        });
      }
      const requiredMissing = keepAsDraft
        ? !propertyName
        : !propertyCategory || !propertyName || !address || !state || !city;
      if (requiredMissing) {
        return res.status(400).json({
          message: keepAsDraft
            ? "Property name is required to save a draft"
            : "Required fields missing",
        });
      }
      if (existingIsDraft && !keepAsDraft) {
        const validationError = listingValidationError({
          contact,
          pincode,
          address,
          latitude,
          longitude,
          frontView,
          offerPrice: totalOfferPrice,
          area: builtUpArea || carpetArea,
        });
        if (validationError) {
          return res.status(400).json({ message: validationError });
        }
      }

      // A rename must stay unique, same as when adding
      if (propertyName !== existing.propertyName) {
        try {
          const [clash] = await db
            .promise()
            .query(
              "SELECT propertyid FROM properties WHERE (propertyName = ? OR seoSlug = ?) AND propertyid <> ? LIMIT 1",
              [propertyName, toSlug(propertyName), Id],
            );
          if (clash.length) {
            return res.status(409).json({ message: "Property name already exists!" });
          }
        } catch (clashError) {
          console.error("Rename check failed:", clashError);
          return res.status(500).json({ message: "Could not check the property name" });
        }
      }

      const listing = resolveListingFields({
        listingType,
        propertyKind,
        propertyCategory,
        existing,
      });

      // Helper: merge old + new images
      const mergeImages = (existingField, newField) => {
        const next = parseImageList(newField);
        return JSON.stringify(next.length ? next : parseImageList(existingField));
      };

      try {
        // Every field the listing forms have, saved the same way for admin, partner and website
        const collected = collectPropertyColumns(req.body, { mode: "edit", privileged: true });
        if (collected.error) {
          return res.status(400).json({ message: collected.error });
        }
        const emiPrincipal = Number(totalOfferPrice) || Number(totalSalesPrice);
        const changes = {
          propertyCategory,
          listingType: listing.listingType,
          propertyKind: listing.propertyKind,
          propertyName,
          state,
          city,
          ...(emiPrincipal > 0 ? { emi: calculateEMI(emiPrincipal) } : {}),
          updated_at: currentdate,
        };
        collected.columns.forEach((column, i) => {
          changes[column] = collected.values[i];
        });
        // Publishing a draft sends it for review; a draft saved again stays a draft
        if (existingIsDraft && !keepAsDraft) changes.approve = "Not Approved";
        // A draft saved before its city was known gets its propertyCityId once the city is set
        if (existingIsDraft && city && !existing.propertyCityId) {
          const [cityRows] = await db
            .promise()
            .query("SELECT cityNACL FROM cities WHERE city = ? LIMIT 1", [city]);
          if (cityRows.length) {
            changes.propertyCityId = `${cityRows[0].cityNACL}-${Id}`;
          } else if (!keepAsDraft) {
            return res.status(404).json({ message: "City not found in database" });
          }
        }
        const updateColumns = Object.keys(changes);
        const updateSQL = `UPDATE properties SET ${updateColumns.map((c) => `${c} = ?`).join(", ")} WHERE propertyid = ?`;
        const values = [...updateColumns.map((c) => changes[c]), Id];

        db.query(updateSQL, values, (err) => {
          if (err) {
            console.error("Update error:", err);
            return res
              .status(500)
              .json({ message: "Update failed", error: err });
          }

          res.status(200).json({
            message: keepAsDraft ? "Draft saved" : "Property updated successfully",
            draft: keepAsDraft,
          });
        });
      } catch (error) {
        console.error("Update error:", error);
        return res.status(500).json({
          message: "Update failed",
          error,
        });
      }
    },
  );
};

// Update property controller
export const update = async (req, res) => {
  const currentdate = moment().format("YYYY-MM-DD HH:mm:ss");
  const Id = req.params.id;
  console.log(Id);

  if (!Id) {
    return res.status(400).json({ message: "Invalid property ID" });
  }

  const files = await convertImagesToWebp(req.files);

  const {
    builderid,
    projectBy,
    possessionDate,
    propertyCategory,
    propertyApprovedBy,
    propertyName,
    address,
    state,
    city,
    pincode,
    location,
    distanceFromCityCenter,
    latitude,
    longitude,
    totalSalesPrice,
    totalOfferPrice,
    stampDuty,
    registrationFee,
    gst,
    advocateFee,
    msebWater,
    maintenance,
    other,
    tags,
    propertyType,
    builtYear,
    ownershipType,
    builtUpArea,
    carpetArea,
    parkingAvailability,
    totalFloors,
    floorNo,
    loanAvailability,
    propertyFacing,
    reraRegistered,
    furnishing,
    waterSupply,
    powerBackup,
    locationFeature,
    sizeAreaFeature,
    parkingFeature,
    terraceFeature,
    ageOfPropertyFeature,
    amenitiesFeature,
    propertyStatusFeature,
    smartHomeFeature,
    securityBenefit,
    primeLocationBenefit,
    rentalIncomeBenefit,
    qualityBenefit,
    capitalAppreciationBenefit,
    ecofriendlyBenefit,
  } = req.body;

  // Validation
  if (
    !propertyCategory ||
    !propertyName ||
    !address ||
    !state ||
    !city ||
    !pincode ||
    !location ||
    !distanceFromCityCenter ||
    !latitude ||
    !longitude ||
    !totalSalesPrice ||
    !totalOfferPrice ||
    !stampDuty ||
    !other ||
    !tags ||
    !ownershipType ||
    !carpetArea ||
    !loanAvailability ||
    !propertyFacing ||
    !waterSupply ||
    !powerBackup ||
    !securityBenefit ||
    !primeLocationBenefit ||
    !rentalIncomeBenefit ||
    !capitalAppreciationBenefit ||
    !ecofriendlyBenefit
  ) {
    return res.status(400).json({ message: "All Fields are required" });
  }

  // Property Registration Fee calculation
  let registrationFees;
  if (totalOfferPrice > 3000000) {
    registrationFees = (30000 / totalOfferPrice) * 100;
  } else {
    registrationFees = ["RentalFlat", "RentalShop", "RentalOffice"].includes(
      propertyCategory,
    )
      ? 0
      : 1;
  }

  const emi = calculateEMI(Number(totalOfferPrice));

  let formattedPossessionDate = null;
  if (possessionDate && possessionDate.trim() !== "") {
    if (
      moment(possessionDate, ["YYYY-MM-DD", moment.ISO_8601], true).isValid()
    ) {
      formattedPossessionDate = moment(possessionDate).format("YYYY-MM-DD");
    }
  }

  const propertyTypeArray = Array.isArray(propertyType)
    ? propertyType
    : typeof propertyType === "string"
      ? propertyType
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)
      : [];
  const propertyTypeJson = JSON.stringify(propertyTypeArray);

  // Fetch existing property
  db.query(
    "SELECT * FROM properties WHERE propertyid = ?",
    [Id],
    async (err, result) => {
      if (err)
        return res.status(500).json({ message: "Database error", error: err });
      if (result.length === 0)
        return res.status(404).json({ message: "Property not found" });

      const existing = result[0];

      // Function to upload new images to S3 or keep existing
      const getImagePaths = async (field) => {
        if (files[field]) {
          const uploadedUrls = [];
          for (const file of files[field]) {
            const url = await uploadToS3(file);
            uploadedUrls.push(url);
          }
          return JSON.stringify(uploadedUrls);
        } else {
          return existing[field]; // keep old images
        }
      };

      try {
        const frontView = await getImagePaths("frontView");
        const sideView = await getImagePaths("sideView");
        const kitchenView = await getImagePaths("kitchenView");
        const hallView = await getImagePaths("hallView");
        const bedroomView = await getImagePaths("bedroomView");
        const bathroomView = await getImagePaths("bathroomView");
        const balconyView = await getImagePaths("balconyView");
        const nearestLandmark = await getImagePaths("nearestLandmark");
        const developedAmenities = await getImagePaths("developedAmenities");

        const updateSQL = `
        UPDATE properties SET 
          builderid=?, projectBy=?, possessionDate=?, propertyCategory=?, propertyApprovedBy=?, propertyName=?, address=?, state=?, city=?, pincode=?, location=?,
          distanceFromCityCenter=?, latitude=?, longitude=?, totalSalesPrice=?, totalOfferPrice=?, emi=?, stampDuty=?, registrationFee=?, gst=?, advocateFee=?, 
          msebWater=?, maintenance=?, other=?, tags=?, propertyType=?, builtYear=?, ownershipType=?,
          builtUpArea=?, carpetArea=?, parkingAvailability=?, totalFloors=?, floorNo=?, loanAvailability=?,
          propertyFacing=?, reraRegistered=?, furnishing=?, waterSupply=?, powerBackup=?, locationFeature=?, sizeAreaFeature=?, parkingFeature=?, terraceFeature=?,
          ageOfPropertyFeature=?, amenitiesFeature=?, propertyStatusFeature=?, smartHomeFeature=?,
          securityBenefit=?, primeLocationBenefit=?, rentalIncomeBenefit=?, qualityBenefit=?, capitalAppreciationBenefit=?, ecofriendlyBenefit=?,
          frontView=?, sideView=?, kitchenView=?, hallView=?, bedroomView=?, bathroomView=?, balconyView=?,
          nearestLandmark=?, developedAmenities=?, updated_at=?
        WHERE propertyid = ?
      `;

        const values = [
          builderid,
          sanitize(projectBy),
          sanitize(formattedPossessionDate),
          propertyCategory,
          propertyApprovedBy,
          propertyName,
          address,
          state,
          city,
          pincode,
          location,
          distanceFromCityCenter,
          latitude,
          longitude,
          totalSalesPrice,
          totalOfferPrice,
          emi,
          stampDuty,
          registrationFees,
          gst,
          advocateFee,
          msebWater,
          maintenance,
          other,
          tags,
          propertyTypeJson,
          builtYear,
          ownershipType,
          builtUpArea,
          carpetArea,
          parkingAvailability,
          totalFloors,
          floorNo,
          loanAvailability,
          propertyFacing,
          reraRegistered,
          furnishing,
          waterSupply,
          powerBackup,
          locationFeature,
          sizeAreaFeature,
          parkingFeature,
          terraceFeature,
          ageOfPropertyFeature,
          amenitiesFeature,
          propertyStatusFeature,
          smartHomeFeature,
          securityBenefit,
          primeLocationBenefit,
          rentalIncomeBenefit,
          qualityBenefit,
          capitalAppreciationBenefit,
          ecofriendlyBenefit,
          frontView,
          sideView,
          kitchenView,
          hallView,
          bedroomView,
          bathroomView,
          balconyView,
          nearestLandmark,
          developedAmenities,
          currentdate,
          Id,
        ];

        db.query(updateSQL, values, (err) => {
          if (err) {
            console.error("Error updating property:", err);
            return res
              .status(500)
              .json({ message: "Update failed", error: err });
          }

          res.status(200).json({ message: "Property updated successfully" });
        });
      } catch (s3Err) {
        console.error("S3 upload error:", s3Err);
        return res
          .status(500)
          .json({ message: "Image upload failed", error: s3Err });
      }
    },
  );
};

export const del = (req, res) => {
  const Id = parseInt(req.params.id);
  if (isNaN(Id)) {
    return res.status(400).json({ message: "Invalid Property ID" });
  }

  const imageFields = [
    "frontView",
    "sideView",
    "kitchenView",
    "hallView",
    "bedroomView",
    "bathroomView",
    "balconyView",
    "nearestLandmark",
    "developedAmenities",
  ];

  // Fetch all image paths from DB
  db.query(
    `SELECT ${imageFields.join(", ")} FROM properties WHERE propertyid = ?`,
    [Id],
    async (err, result) => {
      if (err) {
        console.error("Database error:", err);
        return res.status(500).json({ message: "Database error", error: err });
      }

      if (result.length === 0) {
        return res.status(404).json({ message: "Property not found" });
      }

      const property = result[0];

      // Loop through image fields and delete each image
      for (const field of imageFields) {
        if (property[field]) {
          try {
            const paths = JSON.parse(property[field]);
            if (Array.isArray(paths)) {
              for (const imgPath of paths) {
                if (imgPath.startsWith("http")) {
                  // S3 URL
                  try {
                    await deleteFromS3(imgPath);
                  } catch (s3Err) {
                    console.error(
                      `Failed to delete S3 image ${imgPath}:`,
                      s3Err,
                    );
                  }
                } else {
                  // Local file
                  const fullPath = path.join(process.cwd(), imgPath);
                  fs.unlink(fullPath, (err) => {
                    if (err && err.code !== "ENOENT") {
                      console.error(`Error deleting ${imgPath}:`, err);
                    }
                  });
                }
              }
            }
          } catch (e) {
            console.error(`Failed to parse ${field}:`, e);
          }
        }
      }

      // Delete the property from DB
      db.query("DELETE FROM properties WHERE propertyid = ?", [Id], (err) => {
        if (err) {
          console.error("Error deleting property:", err);
          return res
            .status(500)
            .json({ message: "Database error", error: err });
        }

        res.status(200).json({
          message: "Property and associated images deleted successfully",
        });
      });
    },
  );
};

//**Change status */
export const status = (req, res) => {
  const Id = parseInt(req.params.id);
  console.log(Id);
  if (isNaN(Id)) {
    return res.status(400).json({ message: "Invalid Property ID" });
  }

  db.query(
    "SELECT * FROM properties WHERE propertyid = ?",
    [Id],
    (err, result) => {
      if (err) {
        console.error("Database error:", err);
        return res.status(500).json({ message: "Database error", error: err });
      }

      let status = "";
      if (result[0].status === "Active") {
        status = "Inactive";
      } else {
        status = "Active";
      }
      console.log(status);
      db.query(
        "UPDATE properties SET status = ? WHERE propertyid = ?",
        [status, Id],
        (err, result) => {
          if (err) {
            console.error("Error deleting :", err);
            return res
              .status(500)
              .json({ message: "Database error", error: err });
          }
          res
            .status(200)
            .json({ message: "Property status change successfully" });
        },
      );
    },
  );
};

//**approve property */
export const approve = (req, res) => {
  const Id = parseInt(req.params.id);
  console.log(Id);
  if (isNaN(Id)) {
    return res.status(400).json({ message: "Invalid Property ID" });
  }

  db.query(
    "SELECT * FROM properties WHERE propertyid = ?",
    [Id],
    (err, result) => {
      if (err) {
        console.error("Database error:", err);
        return res.status(500).json({ message: "Database error", error: err });
      }

      let approve = "";
      if (result[0].approve === "Not Approved" || "Rejected") {
        approve = "Approved";
      } else {
        approve = "Not Approved";
      }

      db.query(
        "UPDATE properties SET rejectreason = NULL, approve = ? WHERE propertyid = ?",
        [approve, Id],
        (err, result) => {
          if (err) {
            console.error("Error deleting :", err);
            return res
              .status(500)
              .json({ message: "Database error", error: err });
          }
          res
            .status(200)
            .json({ message: "Property status change successfully" });
        },
      );
    },
  );
};

// get Property Location Latitude and Longitude
export const getPropertyLocation = (req, res) => {
  const Id = parseInt(req.params.id);
  if (isNaN(Id)) {
    return res.status(400).json({ message: "Invalid Property ID" });
  }

  const sql = `
    SELECT latitude, longitude FROM properties
    WHERE properties.propertyid = ?
  `;

  db.query(sql, [Id], (err, result) => {
    if (err) {
      console.error("Error fetching property location:", err);
      return res.status(500).json({ message: "Database error", error: err });
    }

    if (result.length === 0) {
      return res.status(404).json({ message: "Property not found" });
    }

    res.json(result[0]);
  });
};

//* Change Proprty Location */
export const changePropertyLocation = (req, res) => {
  const { latitude, longitude } = req.body;
  if (!latitude || !longitude) {
    return res.status(401).json({ message: "All Field Are Required" });
  }
  const Id = parseInt(req.params.id);
  if (isNaN(Id)) {
    return res.status(400).json({ message: "Invalid Property ID" });
  }

  db.query(
    "SELECT * FROM properties WHERE propertyid = ?",
    [Id],
    (err, result) => {
      if (err) {
        console.error("Database error:", err);
        return res.status(500).json({ message: "Database error", error: err });
      }

      db.query(
        "UPDATE properties SET latitude = ?, longitude = ? WHERE propertyid = ?",
        [latitude, longitude, Id],
        (err, result) => {
          if (err) {
            console.error("Error While changing property location:", err);
            return res
              .status(500)
              .json({ message: "Database error", error: err });
          }
          res
            .status(200)
            .json({ message: "Property Location Change Successfully" });
        },
      );
    },
  );
};

// * UPLOAD Brochure, Video & Video Link *
export const uploadBrochureAndVideo = (req, res) => {
  const propertyId = req.params.id;

  if (!propertyId) {
    return res.status(400).json({ message: "Property Id is required" });
  }

  const brochureFile = req.files?.brochureFile?.[0] || null; // brochure (image/pdf)
  const videoFile = req.files?.videoFile?.[0] || null; // video
  const { videoLink } = req.body; // YouTube link

  if (!brochureFile && !videoFile && !videoLink) {
    return res
      .status(400)
      .json({ message: "No brochure, video, or video link provided" });
  }

  const brochurePath = brochureFile
    ? `/uploads/brochures/${brochureFile.filename}`
    : null;
  const videoPath = videoFile ? `/uploads/videos/${videoFile.filename}` : null;

  // Get old file paths
  db.query(
    "SELECT brochureFile, videoFile, videoLink FROM properties WHERE propertyid = ?",
    [propertyId],
    (err, result) => {
      if (err) {
        console.error("Database error:", err);
        return res.status(500).json({ message: "Database error", error: err });
      }
      if (result.length === 0) {
        return res.status(404).json({ message: "Property not found" });
      }

      const oldBrochure = result[0].brochureFile;
      const oldVideo = result[0].videoFile;
      const oldVideoLink = result[0].videoLink;

      // Delete old files if new ones uploaded
      if (brochureFile && oldBrochure) {
        const oldPath = path.join(process.cwd(), oldBrochure);
        if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
      }
      if (videoFile && oldVideo) {
        const oldPath = path.join(process.cwd(), oldVideo);
        if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
      }

      // Update DB with new paths or link
      db.query(
        "UPDATE properties SET brochureFile = ?, videoFile = ?, videoLink = ? WHERE propertyid = ?",
        [
          brochurePath || oldBrochure,
          videoPath || oldVideo,
          videoLink || oldVideoLink,
          propertyId,
        ],
        (err) => {
          if (err) {
            console.error("Error while saving brochure/video:", err);
            return res
              .status(500)
              .json({ message: "Database error", error: err });
          }

          res.status(200).json({
            message: "Brochure, Video, or Link uploaded successfully",
            brochurePath: brochurePath || oldBrochure,
            videoPath: videoPath || oldVideo,
            videoLink: videoLink || oldVideoLink,
          });
        },
      );
    },
  );
};

// * UPLOAD Brochure & Video Link to S3 *
export const uploadBrochureAndVideoLink = async (req, res) => {
  try {
    const propertyId = req.params.id;
    if (!propertyId) {
      return res.status(400).json({ message: "Property Id is required" });
    }

    const brochureFile = req.file || null; // brochure (image/pdf)
    const { videoLink } = req.body;

    if (!brochureFile && !videoLink) {
      return res
        .status(400)
        .json({ message: "No brochure or video link provided" });
    }

    // Fetch old brochure from DB
    const [oldData] = await new Promise((resolve, reject) => {
      db.query(
        "SELECT brochureFile, videoLink FROM properties WHERE propertyid = ?",
        [propertyId],
        (err, result) => {
          if (err) return reject(err);
          if (!result.length)
            return reject({ status: 404, message: "Property not found" });
          resolve(result);
        },
      );
    });

    let brochureUrl = oldData.brochureFile;

    // Upload new brochure to S3 if provided
    if (brochureFile) {
      let uploadFile = brochureFile;

      // Compress ONLY if image (PDF untouched)
      if (brochureFile.mimetype?.startsWith("image/")) {
        const compressedImage = await convertSingleImageToWebp(brochureFile);
        if (compressedImage) {
          uploadFile = compressedImage;
        }
      }

      // Delete old brochure from S3
      if (oldData.brochureFile) {
        await deleteFromS3(oldData.brochureFile);
      }

      brochureUrl = await uploadToS3(uploadFile);
    }

    // Update DB with new brochure URL & videoLink
    db.query(
      "UPDATE properties SET brochureFile = ?, videoLink = ? WHERE propertyid = ?",
      [brochureUrl, videoLink || oldData.videoLink, propertyId],
      (err) => {
        if (err) {
          console.error("Error updating brochure/video link:", err);
          return res
            .status(500)
            .json({ message: "Database error", error: err });
        }

        res.status(200).json({
          message: "Brochure & Video Link updated successfully",
          brochureUrl,
          videoLink: videoLink || oldData.videoLink,
        });
      },
    );
  } catch (error) {
    console.error("Unexpected error:", error);
    res
      .status(error.status || 500)
      .json({ message: error.message || "Server error" });
  }
};

//* ADD Seo Details */
export const seoDetails = (req, res) => {
  const { seoSlug, pageTitle, seoTittle, seoDescription, propertyDescription } =
    req.body;
  if (!seoSlug || !seoTittle || !seoDescription || !propertyDescription) {
    return res.status(401).json({ message: "All Field Are Required" });
  }
  const Id = parseInt(req.params.id);
  if (isNaN(Id)) {
    return res.status(400).json({ message: "Invalid Property ID" });
  }

  db.query(
    "SELECT * FROM properties WHERE propertyid = ?",
    [Id],
    (err, result) => {
      if (err) {
        console.error("Database error:", err);
        return res.status(500).json({ message: "Database error", error: err });
      }

      db.query(
        "UPDATE properties SET seoSlug = ?, pageTitle = ?, seoTittle = ?, seoDescription = ?, propertyDescription = ? WHERE propertyid = ?",
        [
          seoSlug,
          pageTitle,
          seoTittle,
          seoDescription,
          propertyDescription,
          Id,
        ],
        (err, result) => {
          if (err) {
            console.error("Error While Add Seo Details:", err);
            return res
              .status(500)
              .json({ message: "Database error", error: err });
          }
          res.status(200).json({ message: "Seo Details Add successfully" });
        },
      );
    },
  );
};

export const addRejectReason = (req, res) => {
  const { rejectReason } = req.body;
  if (!rejectReason) {
    return res.status(401).json({ message: "All Field Are Required" });
  }
  const Id = parseInt(req.params.id);
  if (isNaN(Id)) {
    return res.status(400).json({ message: "Invalid Property ID" });
  }

  db.query(
    "SELECT * FROM properties WHERE propertyid = ?",
    [Id],
    (err, result) => {
      if (err) {
        console.error("Database error:", err);
        return res.status(500).json({ message: "Database error", error: err });
      }

      db.query(
        "UPDATE properties SET approve = 'Rejected', rejectreason = ? WHERE propertyid = ?",
        [rejectReason, Id],
        (err, result) => {
          if (err) {
            console.error("Error While Add Reject Reason :", err);
            return res
              .status(500)
              .json({ message: "Database error", error: err });
          }
          res
            .status(200)
            .json({ message: "Property Reject Reason Add successfully" });
        },
      );
    },
  );
};

export const setPropertyCommission = (req, res) => {
  const {
    commissionType,
    commissionAmount,
    commissionPercentage,
    commissionAmountPerSquareFeet,
  } = req.body;

  const Id = parseInt(req.params.id);

  if (!commissionType || isNaN(Id)) {
    return res
      .status(400)
      .json({ message: "Commission type and valid Property ID are required" });
  }

  // Step 1: Fetch property to get required data
  db.query(
    "SELECT * FROM properties WHERE propertyid = ?",
    [Id],
    (err, results) => {
      if (err) {
        console.error("Database error:", err);
        return res.status(500).json({ message: "Database error", error: err });
      }

      if (results.length === 0) {
        return res.status(404).json({ message: "Property not found" });
      }

      const property = results[0];
      let updateSQL = "";
      let updateParams = [];

      // Step 2: Handle different commission types
      if (commissionType === "Fixed") {
        if (!commissionAmount) {
          return res
            .status(400)
            .json({ message: "commissionAmount is required for Fixed type" });
        }

        updateSQL = `UPDATE properties 
                   SET commissionType = ?, commissionAmount = ?, commissionPercentage = NULL, commissionAmountPerSquareFeet = NULL 
                   WHERE propertyid = ?`;
        updateParams = [commissionType, commissionAmount, Id];
      } else if (commissionType === "Percentage") {
        if (!commissionPercentage) {
          return res.status(400).json({
            message: "commissionPercentage is required for Percentage type",
          });
        }

        const totalPrice = parseFloat(property.totalOfferPrice || 0);
        const calculatedAmount = (totalPrice * commissionPercentage) / 100;

        updateSQL = `UPDATE properties 
                   SET commissionType = ?, commissionAmount = ?, commissionPercentage = ?, commissionAmountPerSquareFeet = NULL 
                   WHERE propertyid = ?`;
        updateParams = [
          commissionType,
          calculatedAmount,
          commissionPercentage,
          Id,
        ];
      } else if (commissionType === "PerSquareFeet") {
        if (!commissionAmountPerSquareFeet) {
          return res.status(400).json({
            message:
              "commissionAmountPerSquareFeet is required for PerSquareFeet type",
          });
        }

        const carpetArea = parseFloat(property.carpetArea || 0);
        const calculatedAmount = carpetArea * commissionAmountPerSquareFeet;

        updateSQL = `UPDATE properties 
                   SET commissionType = ?, commissionAmount = ?, commissionAmountPerSquareFeet = ?, commissionPercentage = NULL 
                   WHERE propertyid = ?`;
        updateParams = [
          commissionType,
          calculatedAmount,
          commissionAmountPerSquareFeet,
          Id,
        ];
      } else {
        return res.status(400).json({ message: "Invalid commission type" });
      }

      // Step 3: Run the update
      db.query(updateSQL, updateParams, (err, result) => {
        if (err) {
          console.error("Error While Updating Commission:", err);
          return res
            .status(500)
            .json({ message: "Database error", error: err });
        }
        res
          .status(200)
          .json({ message: "Property commission saved successfully" });
      });
    },
  );
};

// Get all images for a specific property
export const getImages = (req, res) => {
  const userId = req.user?.id;
  if (!userId) {
    return res.status(401).json({ message: "Unauthorized access" });
  }

  const propertyId = parseInt(req.params.id);
  if (isNaN(propertyId)) {
    return res.status(400).json({ message: "Invalid property ID" });
  }

  const sql = `
    SELECT frontView, sideView, hallView, kitchenView,
           bedroomView, balconyView, nearestLandmark,
           bathroomView, developedAmenities
    FROM properties
    WHERE propertyid = ?
  `;

  db.query(sql, [propertyId], (err, results) => {
    if (err) {
      console.error("Error fetching property images:", err);
      return res.status(500).json({ message: "Database error", error: err });
    }

    if (results.length === 0) {
      return res.status(404).json({ message: "Property not found" });
    }

    return res.status(200).json(results[0]);
  });
};

export const v2UpdateImages = async (req, res) => {
  const currentdate = moment().format("YYYY-MM-DD HH:mm:ss");
  const Id = req.params.id;

  if (!Id || isNaN(Id)) {
    return res.status(400).json({ message: "Invalid property ID" });
  }

  try {
    const newImages = req.body;

    db.query(
      "SELECT * FROM properties WHERE propertyid = ?",
      [Id],
      async (err, result) => {
        if (err) {
          console.error("DB error:", err);
          return res
            .status(500)
            .json({ message: "Database error", error: err });
        }

        if (result.length === 0) {
          return res.status(404).json({ message: "Property not found" });
        }

        const existing = result[0];

        // Helper: merge new URLs OR keep old
        const getUpdatedField = (field) => {
          if (newImages[field] && newImages[field].length > 0) {
            return JSON.stringify(newImages[field]); // new S3 URLs
          }
          // JSON columns come back already parsed
          return existing[field] && typeof existing[field] === "object"
            ? JSON.stringify(existing[field])
            : existing[field]; // keep old
        };

        const updateSQL = `
          UPDATE properties SET
            ${LISTING_IMAGE_KEYS.map((key) => `${key} = ?`).join(", ")},
            updated_at = ?
          WHERE propertyid = ?
        `;

        const values = [
          ...LISTING_IMAGE_KEYS.map(getUpdatedField),
          currentdate,
          Id,
        ];

        db.query(updateSQL, values, async (err) => {
          if (err) {
            console.error("Update error:", err);
            return res
              .status(500)
              .json({ message: "Update failed", error: err });
          }

          res.status(200).json({
            message: "Property images updated successfully",
          });
        });
      },
    );
  } catch (err) {
    console.error("Update error:", err);
    return res.status(500).json({
      message: "Update failed",
      error: err,
    });
  }
};

export const updateImages = async (req, res) => {
  const currentdate = moment().format("YYYY-MM-DD HH:mm:ss");
  const Id = req.params.id;

  if (!Id || isNaN(Id)) {
    return res.status(400).json({ message: "Invalid property ID" });
  }

  try {
    const files = await convertImagesToWebp(req.files);

    // Fetch existing property to preserve old images if not replaced
    db.query(
      "SELECT * FROM properties WHERE propertyid = ?",
      [Id],
      async (err, result) => {
        if (err) {
          console.error("DB error:", err);
          return res
            .status(500)
            .json({ message: "Database error", error: err });
        }

        if (result.length === 0) {
          return res.status(404).json({ message: "Property not found" });
        }

        const existing = result[0];

        // Upload new images to S3 if provided, else keep old paths
        const getImagePaths = async (field) => {
          if (files[field]) {
            const urls = [];
            for (const file of files[field]) {
              const url = await uploadToS3(file); // Upload to S3
              urls.push(url);
            }
            return JSON.stringify(urls);
          } else {
            return existing[field]; // keep old S3 URLs or local paths
          }
        };

        // Prepare all image fields
        const frontView = await getImagePaths("frontView");
        const sideView = await getImagePaths("sideView");
        const kitchenView = await getImagePaths("kitchenView");
        const hallView = await getImagePaths("hallView");
        const bedroomView = await getImagePaths("bedroomView");
        const bathroomView = await getImagePaths("bathroomView");
        const balconyView = await getImagePaths("balconyView");
        const nearestLandmark = await getImagePaths("nearestLandmark");
        const developedAmenities = await getImagePaths("developedAmenities");

        const updateSQL = `
          UPDATE properties SET 
            frontView = ?, sideView = ?, kitchenView = ?, hallView = ?, bedroomView = ?, bathroomView = ?, 
            balconyView = ?, nearestLandmark = ?, developedAmenities = ?, updated_at = ?
          WHERE propertyid = ?
        `;

        const values = [
          frontView,
          sideView,
          kitchenView,
          hallView,
          bedroomView,
          bathroomView,
          balconyView,
          nearestLandmark,
          developedAmenities,
          currentdate,
          Id,
        ];

        db.query(updateSQL, values, (err) => {
          if (err) {
            console.error("Update error:", err);
            return res
              .status(500)
              .json({ message: "Update failed", error: err });
          }

          res.status(200).json({
            message: "Property images updated successfully",
          });
        });
      },
    );
  } catch (err) {
    console.error("Image conversion or S3 upload error:", err);
    return res
      .status(500)
      .json({ message: "File conversion/upload failed", error: err });
  }
};

export const deleteImages = async (req, res) => {
  const Id = parseInt(req.params.id);
  const imageType = req.query.type; // use query param instead of req.body

  if (isNaN(Id)) {
    return res.status(400).json({ message: "Invalid Property ID" });
  }

  if (!imageType) {
    return res.status(400).json({ message: "Missing image type" });
  }

  try {
    // Fetch the image array string
    db.query(
      `SELECT ?? FROM properties WHERE propertyid = ?`,
      [imageType, Id],
      async (err, result) => {
        if (err) {
          console.error("Error fetching images:", err);
          return res
            .status(500)
            .json({ message: "Database error", error: err });
        }

        if (result.length === 0) {
          return res.status(404).json({ message: "Property not found" });
        }

        const images = JSON.parse(result[0][imageType] || "[]");

        if (!images.length) {
          return res.status(404).json({ message: "No images to delete" });
        }

        // Delete images from S3 or filesystem
        await Promise.all(
          images.map(async (imgPath) => {
            try {
              if (imgPath.startsWith("http")) {
                // S3 URL
                await deleteFromS3(imgPath);
              } else {
                // Local file
                const fullPath = path.join(process.cwd(), imgPath);
                fs.unlink(fullPath, (err) => {
                  if (err && err.code !== "ENOENT") {
                    console.warn(
                      `Could not delete file: ${fullPath}`,
                      err.message,
                    );
                  }
                });
              }
            } catch (deleteErr) {
              console.error(`Error deleting image ${imgPath}:`, deleteErr);
            }
          }),
        );

        // Update DB to remove image references
        db.query(
          `UPDATE properties SET ?? = ? WHERE propertyid = ?`,
          [imageType, JSON.stringify([]), Id],
          (err) => {
            if (err) {
              console.error("Error updating DB:", err);
              return res
                .status(500)
                .json({ message: "DB update failed", error: err });
            }

            res.status(200).json({ message: "Images deleted successfully" });
          },
        );
      },
    );
  } catch (err) {
    console.error("Unexpected error:", err);
    res.status(500).json({ message: "Unexpected error", error: err });
  }
};

// ** New Additional Info Add API **
export const additionalInfoAdd = (req, res) => {
  const currentdate = moment().format("YYYY-MM-DD HH:mm:ss");

  const {
    propertyid,
    wing,
    floor,
    flatno,
    direction,
    ageofconstruction,
    carpetarea,
    superbuiltup,
    salesprice,
    description,
    ownercontact,
  } = req.body;

  // Files check
  const owneradhar = req.files?.owneradhar
    ? req.files.owneradhar[0].filename
    : null;
  const ownerpan = req.files?.ownerpan ? req.files.ownerpan[0].filename : null;
  const schedule = req.files?.schedule ? req.files.schedule[0].filename : null;
  const signed = req.files?.signed ? req.files.signed[0].filename : null;
  const satbara = req.files?.satbara ? req.files.satbara[0].filename : null;
  const ebill = req.files?.ebill ? req.files.ebill[0].filename : null;

  const insertSQL = `
    INSERT INTO propertiesinfo 
    (propertyid, wing, floor, flatno, direction, ageofconstruction, carpetarea, superbuiltup, salesprice, description, ownercontact,
      owneradhar, ownerpan, schedule, signed, satbara, ebill, updated_at, created_at) 
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  db.query(
    insertSQL,
    [
      propertyid,
      wing,
      floor,
      flatno,
      direction,
      ageofconstruction,
      carpetarea,
      superbuiltup,
      salesprice,
      description,
      ownercontact,
      owneradhar,
      ownerpan,
      schedule,
      signed,
      satbara,
      ebill,
      currentdate,
      currentdate,
    ],
    (insertErr, insertResult) => {
      if (insertErr) {
        console.error("Error inserting:", insertErr);
        return res
          .status(500)
          .json({ message: "Database error", error: insertErr });
      }

      res.status(201).json({
        message: "Additional Info added successfully",
        Id: insertResult.insertId,
      });
    },
  );
};

// ** Additional Info Edit API **
export const editAdditionalInfo = (req, res) => {
  const currentdate = moment().format("YYYY-MM-DD HH:mm:ss");
  const Id = parseInt(req.params.id);

  if (isNaN(Id)) {
    return res.status(400).json({ message: "Invalid Property Info ID" });
  }

  const {
    wing,
    floor,
    flatno,
    direction,
    ageofconstruction,
    carpetarea,
    superbuiltup,
    salesprice,
    description,
    ownercontact,
  } = req.body;

  // Files check
  const owneradhar = req.files?.owneradhar
    ? req.files.owneradhar[0].filename
    : null;
  const ownerpan = req.files?.ownerpan ? req.files.ownerpan[0].filename : null;
  const schedule = req.files?.schedule ? req.files.schedule[0].filename : null;
  const signed = req.files?.signed ? req.files.signed[0].filename : null;
  const satbara = req.files?.satbara ? req.files.satbara[0].filename : null;
  const ebill = req.files?.ebill ? req.files.ebill[0].filename : null;

  // Start fields and values
  let updateFields = [
    "wing = ?",
    "floor = ?",
    "flatno = ?",
    "direction = ?",
    "ageofconstruction = ?",
    "carpetarea = ?",
    "superbuiltup = ?",
    "salesprice = ?",
    "description = ?",
    "ownercontact = ?",
    "updated_at = ?",
  ];

  const updateValues = [
    wing,
    floor,
    flatno,
    direction,
    ageofconstruction,
    carpetarea,
    superbuiltup,
    salesprice,
    description,
    ownercontact,
    currentdate,
  ];

  // Dynamically add files if uploaded
  if (owneradhar) {
    updateFields.push("owneradhar = ?");
    updateValues.push(owneradhar);
  }
  if (ownerpan) {
    updateFields.push("ownerpan = ?");
    updateValues.push(ownerpan);
  }
  if (schedule) {
    updateFields.push("schedule = ?");
    updateValues.push(schedule);
  }
  if (signed) {
    updateFields.push("signed = ?");
    updateValues.push(signed);
  }
  if (satbara) {
    updateFields.push("satbara = ?");
    updateValues.push(satbara);
  }
  if (ebill) {
    updateFields.push("ebill = ?");
    updateValues.push(ebill);
  }

  const updateSQL = `UPDATE propertiesinfo SET ${updateFields.join(
    ", ",
  )} WHERE propertyinfoid = ?`;

  updateValues.push(Id);

  db.query(updateSQL, updateValues, (err, result) => {
    if (err) {
      console.error("Error updating:", err);
      return res.status(500).json({ message: "Database error", error: err });
    }
    res.status(200).json({
      message: "Additional Info updated successfully",
      affectedRows: result.affectedRows,
    });
  });
};

// Get Property Info
export const propertyInfo = (req, res) => {
  const Id = parseInt(req.params.id);
  if (isNaN(Id))
    return res.status(400).json({ message: "Invalid Property ID" });

  const sql = "SELECT * FROM propertiesinfo WHERE propertyid = ?";
  db.query(sql, [Id], (err, result) => {
    if (err) {
      console.error("Error fetching property:", err);
      return res.status(500).json({ message: "Database error", error: err });
    }
    if (result.length === 0) {
      return res.status(201).json({ propertyid: Id });
    }
    res.json(result[0]);
  });
};

// Add Additional Info Using CSV
export const addCsvFileForFlat = async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ message: "CSV file is required" });
  }

  const propertyId = parseInt(req.params?.propertyid);
  if (isNaN(propertyId)) {
    return res.status(400).json({ message: "Invalid Property ID" });
  }

  const results = [];

  const filePath = req.file.path;

  const stream = fs.createReadStream(filePath).pipe(csv());

  let responded = false; // Prevent multiple responses

  stream.on("data", (row) => {
    results.push(row);
  });

  stream.on("end", () => {
    const values = results.map((row) => [
      row.propertyid || propertyId,
      row.Mouza || null,
      row.Khasra_No || null,
      row.Wing || null,
      row.Wing_Facing || null,
      row.Floor_No || null,
      row.Flat_No || null,
      row.Flat_Facing || null,
      row.BHK_Type || null,
      row.Carpet_Area || null,
      row.Builtup_Area || null,
      row.Super_Builtup_Area || null,
      row.Additional_Area || null,
      row.Payable_Area || null,
      row.SQFT_Price || null,
      row.Basic_Cost || null,
      row.Stamp_Duty || null,
      row.Registration || null,
      row.Advocate_Fee || null,
      row.GOV_Water_Charge || null,
      row.Maintenance || null,
      row.GST || null,
      row.Other_Charges || null,
      row.Total_Cost || null,
      row.updated_at || new Date(),
      row.created_at || new Date(),
    ]);

    const query = `
      INSERT INTO propertiesinfo (
        propertyid, mouza, khasrano, wing, wingfacing, floorno, flatno, flatfacing, type,
        carpetarea, builtuparea, superbuiltuparea, additionalarea, payablearea, sqftprice, basiccost,
        stampduty, registration, advocatefee, watercharge, maintenance, gst, other, totalcost,
        updated_at, created_at
      ) VALUES ?
    `;

    db.query(query, [values], (err, result) => {
      fs.unlink(filePath, (unlinkErr) => {
        if (unlinkErr) {
          console.error("Error deleting file:", unlinkErr);
        }
      });

      if (responded) return; // Avoid duplicate response
      if (err) {
        console.error("Database error:", err);
        responded = true;
        return res.status(500).json({
          message: "Failed to insert CSV data into database.",
          error: err.sqlMessage || err.message,
        });
      }

      responded = true;
      return res.status(200).json({
        message: "CSV data inserted successfully.",
        insertedRows: result.affectedRows,
      });
    });
  });

  stream.on("error", (csvError) => {
    fs.unlink(filePath, (unlinkErr) => {
      if (unlinkErr) {
        console.error("Error deleting file after CSV error:", unlinkErr);
      }
    });

    if (!responded) {
      responded = true;
      console.error("CSV parsing error:", csvError);
      return res.status(500).json({
        message: "Error reading CSV file.",
        error: csvError.message,
      });
    }
  });
};

// Add Additional Info Using CSV
export const addCsvFileForPlot = async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ message: "CSV file is required" });
  }

  const propertyId = parseInt(req.params?.propertyid);
  if (isNaN(propertyId)) {
    return res.status(400).json({ message: "Invalid Property ID" });
  }

  const results = [];

  const filePath = req.file.path;

  const stream = fs.createReadStream(filePath).pipe(csv());

  let responded = false; // Prevent multiple responses

  stream.on("data", (row) => {
    results.push(row);
  });

  stream.on("end", () => {
    const values = results.map((row) => [
      row.propertyid || propertyId,
      row.Mouza || null,
      row.Khasra_No || null,
      row.Plot_No || null,
      row.Facing || null,
      row.Plot_Size || null,
      row.Plot_Area || null,
      row.SQFT_Price || null,
      row.Basic_Cost || null,
      row.Stamp_Duty || null,
      row.Registration || null,
      row.Advocate_Fee || null,
      row.Maintenance || null,
      row.GST || null,
      row.Other_Charges || null,
      row.Total_Cost || null,
      row.updated_at || new Date(),
      row.created_at || new Date(),
    ]);

    const query = `
      INSERT INTO propertiesinfo (
        propertyid, mouza, khasrano, plotno, plotfacing, plotsize,
        payablearea, sqftprice, basiccost,
        stampduty, registration, advocatefee, maintenance, gst, other, totalcost,
        updated_at, created_at
      ) VALUES ?
    `;

    db.query(query, [values], (err, result) => {
      fs.unlink(filePath, (unlinkErr) => {
        if (unlinkErr) {
          console.error("Error deleting file:", unlinkErr);
        }
      });

      if (responded) return; // Avoid duplicate response
      if (err) {
        console.error("Database error:", err);
        responded = true;
        return res.status(500).json({
          message: "Failed to insert CSV data into database.",
          error: err.sqlMessage || err.message,
        });
      }

      responded = true;
      return res.status(200).json({
        message: "CSV data inserted successfully.",
        insertedRows: result.affectedRows,
      });
    });
  });

  stream.on("error", (csvError) => {
    fs.unlink(filePath, (unlinkErr) => {
      if (unlinkErr) {
        console.error("Error deleting file after CSV error:", unlinkErr);
      }
    });

    if (!responded) {
      responded = true;
      console.error("CSV parsing error:", csvError);
      return res.status(500).json({
        message: "Error reading CSV file.",
        error: csvError.message,
      });
    }
  });
};

// ** Fetch Property Information by ID **
export const fetchAdditionalInfo = (req, res) => {
  const Id = parseInt(req.params.id);
  if (isNaN(Id)) {
    return res.status(400).json({ message: "Invalid Property ID" });
  }

  const sql = `SELECT * FROM propertiesinfo WHERE propertyid = ? ORDER BY propertyinfoid`;

  db.query(sql, [Id], (err, result) => {
    if (err) {
      console.error("Error fetching property Details:", err);
      return res.status(500).json({ message: "Database error", error: err });
    }

    if (result.length === 0) {
      return res
        .status(404)
        .json({ message: "Property Additional Information not found" });
    }

    res.json(result); // Return only the first property
  });
};
